import { execFile } from 'node:child_process';
import { errorMessage, mergeSuiteDecisions, selectSuiteDecisions, type SuiteDecision, type SuiteDecisionCache } from '@ci/core';
import type { Store } from './store.js';
import { checkIssuer } from './suite-login.js';

/**
 * D9 (docs/PDI-D9-PLAN.md): the read-only copy of the suite decision index in pdi. Two sources behind `fetchPage`:
 * - pdi as a service (DA4): with CI_PDI_URL (the remote pdi MCP address) `GET <url>/api/v1/decisions/changes`, with
 *   DI Definition's own service token (client credentials of CI_SUITE_CLIENT_ID/CI_SUITE_CLIENT_SECRET at
 *   CI_SUITE_ISSUER; role di-decision:decisions-reader from di-identity's serviceRoles), kept until shortly before it
 *   expires;
 * - else `pdi-records changes` (pdi D7) run as CI_SUITE_DECISIONS_CMD (e.g. `uv run --directory /srv/pdi
 *   pdi-records`), split like a shell would and run without one.
 * A failure keeps the last copy and records why (never a token, a secret or the command's output). The copy is the
 * installation's, kept with `default`.
 */

export interface SuiteDecisionsOptions {
  /** The command; empty = off. Defaults to CI_SUITE_DECISIONS_CMD. */
  cmd?: string;
  env?: NodeJS.ProcessEnv;
  clock?: () => Date;
  /** Decisions per page (`--limit`). */
  pageSize?: number;
  /** The whole refresh at most this long. */
  budgetMs?: number;
  /** pdi as a service; defaults to CI_PDI_URL. Wins over the command. */
  pdiUrl?: string;
  /** For tests: the HTTP client. */
  fetch?: typeof fetch;
}

export interface SuiteDecisionsStatus {
  enabled: boolean;
  fetchedAt?: string;
  /** Why the last refresh failed: the copy is stale. */
  error?: string;
  count: number;
}

const MAX_PAGES = 50;
const TOKEN_MARGIN_MS = 30_000;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** The pdi address alone (https, http only on localhost); a trailing /mcp is dropped. Throws on anything else. */
export function pdiBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '').replace(/\/mcp$/, '');
  const u = new URL(trimmed);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && LOCAL_HOSTS.has(u.hostname))) throw new Error('CI_PDI_URL must be https (http only on localhost)');
  if (u.pathname !== '/' || u.search || u.hash || u.username || u.password) throw new Error('CI_PDI_URL is the address alone, e.g. https://mcp.example.com');
  return u.origin;
}
const MAX_OUTPUT = 32 * 1024 * 1024;

/** Splits a command line into arguments: spaces separate, '…' and "…" group, \ escapes; nothing is expanded. */
export function splitCommand(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quote: string | undefined;
  let has = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quote) {
      if (c === quote) quote = undefined;
      else if (c === '\\' && quote === '"' && i + 1 < line.length) cur += line[++i];
      else cur += c;
    } else if (c === "'" || c === '"') {
      quote = c;
      has = true;
    } else if (c === '\\' && i + 1 < line.length) {
      cur += line[++i];
      has = true;
    } else if (/\s/.test(c)) {
      if (has || cur) out.push(cur);
      cur = '';
      has = false;
    } else cur += c;
  }
  if (has || cur) out.push(cur);
  return out;
}

export class SuiteDecisions {
  private readonly argv: string[];
  private readonly env: NodeJS.ProcessEnv;
  private readonly clock: () => Date;
  private readonly pageSize: number;
  private readonly budgetMs: number;
  private readonly pdiUrl: string;
  private readonly http: typeof fetch;
  private token?: { value: string; until: number };
  private running?: Promise<{ ok: boolean }>;

  constructor(
    private readonly store: Store,
    opts: SuiteDecisionsOptions = {},
  ) {
    this.argv = splitCommand(opts.cmd ?? process.env.CI_SUITE_DECISIONS_CMD ?? '');
    this.env = opts.env ?? process.env;
    this.clock = opts.clock ?? (() => new Date());
    this.pageSize = opts.pageSize ?? 200;
    this.budgetMs = opts.budgetMs ?? 20_000;
    this.pdiUrl = (opts.pdiUrl ?? this.env.CI_PDI_URL ?? '').trim();
    this.http = opts.fetch ?? fetch;
  }

  get enabled() {
    return this.pdiUrl !== '' || this.argv.length > 0;
  }

  /** Brings the copy up to date; one refresh at a time (a second caller shares the running one). Never throws. */
  refresh(): Promise<{ ok: boolean }> {
    if (!this.enabled) return Promise.resolve({ ok: false });
    this.running ??= this.refreshNow().finally(() => (this.running = undefined));
    return this.running;
  }

  async status(): Promise<SuiteDecisionsStatus> {
    if (!this.enabled) return { enabled: false, count: 0 };
    const c = await this.store.suiteDecisions();
    return { enabled: true, ...(c.fetchedAt && { fetchedAt: c.fetchedAt }), ...(c.error && { error: c.error }), count: c.decisions.length };
  }

  /** The decisions of a change and/or matching the words, with the state of the copy; nothing when off. */
  async find(f: { change?: string; q?: string }): Promise<SuiteDecisionsStatus & { decisions: SuiteDecision[] }> {
    if (!this.enabled) return { enabled: false, count: 0, decisions: [] };
    const [status, c] = await Promise.all([this.status(), this.store.suiteDecisions()]);
    return { ...status, decisions: selectSuiteDecisions(c.decisions, f) };
  }

  private async refreshNow(): Promise<{ ok: boolean }> {
    const deadline = Date.now() + this.budgetMs;
    let cursor = (await this.store.suiteDecisions()).next;
    const pages: { decisions: unknown[]; next?: string }[] = [];
    try {
      for (let n = 0; ; n++) {
        if (n >= MAX_PAGES) throw new Error('too many pages');
        const left = deadline - Date.now();
        const page = this.pdiUrl ? await this.fetchApiPage(cursor, left) : await this.fetchPage(cursor, left);
        pages.push(page);
        cursor = page.next ?? cursor;
        if (page.complete) break;
      }
    } catch (e) {
      const error = errorMessage(e).slice(0, 300);
      await this.store.updateSuiteDecisions((c) => ({ ...c, error }));
      return { ok: false };
    }
    const at = this.clock().toISOString();
    await this.store.updateSuiteDecisions((c) => pages.reduce<SuiteDecisionCache>((acc, p) => mergeSuiteDecisions(acc, p.decisions, p.next, at), c));
    return { ok: true };
  }

  /** DI Definition's service token for pdi (client credentials); reused until shortly before it expires. */
  private async serviceToken(timeoutMs: number): Promise<string> {
    if (this.token && Date.now() < this.token.until) return this.token.value;
    const issuer = this.env.CI_SUITE_ISSUER?.trim();
    const secret = this.env.CI_SUITE_CLIENT_SECRET?.trim();
    if (!issuer || !secret) throw new Error('CI_PDI_URL needs CI_SUITE_ISSUER and CI_SUITE_CLIENT_SECRET for the service token');
    checkIssuer(issuer);
    const clientId = this.env.CI_SUITE_CLIENT_ID?.trim() || 'di-definition';
    const signal = AbortSignal.timeout(Math.max(1, timeoutMs));
    const meta = await this.http(`${issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`, { signal });
    const endpoint = meta.ok ? ((await meta.json()) as { token_endpoint?: unknown }).token_endpoint : undefined;
    if (typeof endpoint !== 'string' || !endpoint.startsWith(new URL(issuer).origin + '/')) throw new Error(`the suite issuer gave no token endpoint (HTTP ${meta.status})`);
    const res = await this.http(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId, client_secret: secret }),
      signal,
    });
    const body = (res.ok ? await res.json() : {}) as { access_token?: unknown; expires_in?: unknown };
    if (typeof body.access_token !== 'string' || !body.access_token) throw new Error(`the suite did not give DI Definition a service token (HTTP ${res.status})`);
    const seconds = typeof body.expires_in === 'number' && body.expires_in > 0 ? body.expires_in : 60;
    this.token = { value: body.access_token, until: Date.now() + Math.max(0, seconds * 1000 - TOKEN_MARGIN_MS) };
    return this.token.value;
  }

  /** One page from pdi's read API; throws with a short reason (status and pdi's own reason, never the token). */
  private async fetchApiPage(since: string | undefined, timeoutMs: number): Promise<{ decisions: unknown[]; next?: string; complete: boolean }> {
    if (timeoutMs <= 0) throw new Error('refresh took too long');
    const base = pdiBaseUrl(this.pdiUrl);
    const token = await this.serviceToken(timeoutMs);
    const query = new URLSearchParams({ ...(since && { since }), limit: String(this.pageSize) });
    const res = await this.http(`${base}/api/v1/decisions/changes?${query}`, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
      signal: AbortSignal.timeout(Math.max(1, timeoutMs)),
    });
    let a: { decisions?: unknown; next?: unknown; complete?: unknown; error?: unknown } = {};
    try {
      a = (await res.json()) as typeof a;
    } catch {
      a = {};
    }
    if (!res.ok) {
      if (res.status === 401) this.token = undefined;
      const reason = typeof a.error === 'string' ? `: ${a.error.replace(/\s+/g, ' ').slice(0, 200)}` : '';
      throw new Error(`pdi answered ${res.status}${reason}`);
    }
    if (!Array.isArray(a.decisions)) throw new Error('pdi gave an answer that is not JSON of the expected shape');
    return { decisions: a.decisions, ...(typeof a.next === 'string' && { next: a.next }), complete: a.complete !== false };
  }

  /** One page of `pdi-records changes`; throws with a short reason (exit code, time, bad answer). */
  private fetchPage(since: string | undefined, timeoutMs: number): Promise<{ decisions: unknown[]; next?: string; complete: boolean }> {
    if (timeoutMs <= 0) return Promise.reject(new Error('refresh took too long'));
    const [file, ...base] = this.argv;
    const args = [...base, 'changes', ...(since ? ['--since', since] : []), '--limit', String(this.pageSize)];
    return new Promise((resolve, reject) => {
      execFile(file!, args, { env: this.env, timeout: timeoutMs, maxBuffer: MAX_OUTPUT, windowsHide: true }, (err, stdout) => {
        if (err) {
          const e = err as NodeJS.ErrnoException & { killed?: boolean; code?: number | string };
          return reject(new Error(e.killed ? 'refresh took too long' : typeof e.code === 'number' ? `pdi-records changes exited ${e.code}` : `pdi-records could not start (${String(e.code ?? 'error')})`));
        }
        try {
          const a = JSON.parse(stdout) as { decisions?: unknown; next?: unknown; complete?: unknown };
          if (!Array.isArray(a.decisions)) throw new Error('no decisions');
          resolve({ decisions: a.decisions, ...(typeof a.next === 'string' && { next: a.next }), complete: a.complete !== false });
        } catch {
          reject(new Error('pdi-records changes gave an answer that is not JSON of the expected shape'));
        }
      });
    });
  }
}
