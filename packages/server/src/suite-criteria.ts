import { createPublicKey, verify, type KeyObject } from 'node:crypto';
import { parseAcceptanceCriteria, type RequirementItem } from '@ci/core';
import type { SuiteLoginConfig } from './suite-login.js';

/**
 * A story's acceptance criteria for another suite application (step Q4 of dbqm45/qa-platform
 * docs/plan-quality-service.pl.md: DI Quality shows each criterion next to the latest test results that name it). A
 * machine read: the caller sends an access token of its suite service account (client_credentials at di-identity), and
 * the route checks it here without dependencies, the way di-identity checks a service token: RS256 with a key from the
 * issuer's JWKS (never one the token names itself), `iss`, `aud` = this application, `exp`/`nbf`/`iat`, a token of a
 * service account (`client_id` = `azp`, `preferred_username` = `service-account-<azp>`), `azp` among the allowed
 * applications and the role `items-reader` of this application. Only the criteria leave: no analysis, no questions, no
 * decisions.
 */
export const SUITE_CRITERIA_PATH = '/api/suite/criteria';
export const SUITE_CRITERIA_ROLE = 'items-reader';
export const SUITE_CRITERIA_PER_MINUTE = 120;
/** The applications whose service accounts may read criteria when `CI_SUITE_CRITERIA_CLIENTS` is not set. */
export const DEFAULT_CRITERIA_CLIENTS = ['di-quality'];

const SKEW_S = 60;
const TIMEOUT_MS = 5000;
const CACHE_MS = 3_600_000;
/** An unknown key id refetches the JWKS at most this often (a rotated key), so a stream of forged tokens costs nothing. */
const REFETCH_MS = 5 * 60_000;
const CLIENT_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;

/** The applications allowed to read criteria, from `CI_SUITE_CRITERIA_CLIENTS` (a comma list of client ids). */
export function criteriaClients(env: NodeJS.ProcessEnv = process.env): string[] {
  const raw = env.CI_SUITE_CRITERIA_CLIENTS?.trim();
  if (!raw) return DEFAULT_CRITERIA_CLIENTS;
  const list = raw.split(',').map((c) => c.trim()).filter(Boolean);
  const bad = list.filter((c) => !CLIENT_PATTERN.test(c));
  if (bad.length) throw new Error(`CI_SUITE_CRITERIA_CLIENTS must list suite client ids (a-z, 0-9 and -), not ${bad.map((b) => `"${b}"`).join(', ')}.`);
  return list;
}

/** A criterion as the caller shows it: the id tests name (`@KEY:AC-n`) and its text. */
export interface Criterion {
  id: string;
  text: string;
}

/** The criteria numbered AC-1…AC-n, as the item page shows them, also when the connector did not group them. */
export function criteriaOf(r: Pick<RequirementItem, 'acScenarios' | 'acceptanceCriteria'>): Criterion[] {
  return (r.acScenarios ?? parseAcceptanceCriteria(r.acceptanceCriteria)).map((s) => ({ id: s.id, text: s.text }));
}

/** Why a token was refused: `401` when it is not a valid suite token, `403` when it may not read this, `400` for a bad request it names. */
export class TokenRefused extends Error {
  constructor(
    readonly status: 400 | 401 | 403,
    message: string,
  ) {
    super(message);
  }
}

const decode = (segment: string): Record<string, unknown> => {
  const v: unknown = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not a JSON object');
  return v as Record<string, unknown>;
};
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : typeof v === 'string' ? [v] : []);
const record = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);
const text = (v: unknown) => (typeof v === 'string' ? v : undefined);

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/** Checks the access tokens of suite service accounts that read criteria. */
export class ServiceTokenVerifier {
  private jwksUri?: { value: string; at: number };
  private keys = new Map<string, KeyObject>();
  private keysAt = 0;

  constructor(
    private readonly cfg: Pick<SuiteLoginConfig, 'issuer' | 'clientId'>,
    private readonly clients: string[],
    private readonly now: () => number = Date.now,
  ) {}

  private async discover(): Promise<string> {
    if (this.jwksUri && this.now() - this.jwksUri.at < CACHE_MS) return this.jwksUri.value;
    const d = record(await getJson(`${this.cfg.issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`));
    if (d?.issuer !== this.cfg.issuer || typeof d.jwks_uri !== 'string') throw new Error('the identity service gave no matching discovery document');
    this.jwksUri = { value: d.jwks_uri, at: this.now() };
    return d.jwks_uri;
  }

  private async key(kid: string): Promise<KeyObject | undefined> {
    const fresh = this.now() - this.keysAt < CACHE_MS;
    if (fresh && this.keys.has(kid)) return this.keys.get(kid);
    if (fresh && this.now() - this.keysAt < REFETCH_MS) return undefined;
    const { keys } = (record(await getJson(await this.discover())) ?? {}) as { keys?: unknown };
    const next = new Map<string, KeyObject>();
    for (const k of Array.isArray(keys) ? keys : []) {
      const j = record(k);
      if (j?.kty !== 'RSA' || typeof j.kid !== 'string' || typeof j.n !== 'string' || typeof j.e !== 'string') continue;
      if (j.use !== undefined && j.use !== 'sig') continue;
      next.set(j.kid, createPublicKey({ key: { kty: 'RSA', n: j.n, e: j.e }, format: 'jwk' }));
    }
    this.keys = next;
    this.keysAt = this.now();
    return next.get(kid);
  }

  /** The calling application's client id; throws `TokenRefused`, or an Error when the identity service cannot be read. */
  async check(authorization: string | undefined): Promise<string> {
    const c = await this.claims(authorization, 'Send an access token of a suite service account: Authorization: Bearer <token>.');
    const azp = text(c.azp);
    // A service account's token, never a person's or an agent's (di-identity, src/auth/oidc.ts).
    const service = !!azp && c.kind === undefined && text(c.client_id) === azp && text(c.preferred_username) === `service-account-${azp}`;
    if (!service) throw new TokenRefused(403, 'Only a suite service account may read criteria.');
    if (!this.clients.includes(azp)) throw new TokenRefused(403, `The application ${azp} may not read criteria.`);
    const roles = strings(record(record(c.resource_access)?.[this.cfg.clientId])?.roles);
    if (!roles.includes(SUITE_CRITERIA_ROLE)) throw new TokenRefused(403, `The service account needs the role ${this.cfg.clientId}:${SUITE_CRITERIA_ROLE}.`);
    return azp;
  }

  /**
   * The claims of a suite access token for this application: RS256 with a key of the issuer's JWKS, `iss`, `aud`,
   * `exp`/`nbf`/`iat`. Who it belongs to is the caller's check. Throws `TokenRefused` (401), or an Error when the
   * identity service cannot be read.
   */
  async claims(authorization: string | undefined, missing = 'Send a suite access token: Authorization: Bearer <token>.'): Promise<Record<string, unknown>> {
    const m = /^Bearer ([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(authorization ?? '');
    if (!m) throw new TokenRefused(401, missing);
    const [, h, b, s] = m as unknown as [string, string, string, string];
    let header: Record<string, unknown>;
    let c: Record<string, unknown>;
    try {
      header = decode(h);
      c = decode(b);
    } catch {
      throw new TokenRefused(401, 'The token is not a JWT.');
    }
    if (header.alg !== 'RS256' || typeof header.kid !== 'string') throw new TokenRefused(401, 'The token is not signed with RS256.');
    const key = await this.key(header.kid);
    if (!key || !verify('sha256', Buffer.from(`${h}.${b}`), key, Buffer.from(s, 'base64url'))) throw new TokenRefused(401, 'The token is not signed by the suite.');
    const now = Math.floor(this.now() / 1000);
    if (c.iss !== this.cfg.issuer) throw new TokenRefused(401, 'The token comes from another issuer.');
    if (!strings(c.aud).includes(this.cfg.clientId)) throw new TokenRefused(401, 'The token is not for this application.');
    if (typeof c.exp !== 'number' || c.exp + SKEW_S < now) throw new TokenRefused(401, 'The token has expired.');
    if ((typeof c.nbf === 'number' && c.nbf - SKEW_S > now) || (typeof c.iat === 'number' && c.iat - SKEW_S > now)) throw new TokenRefused(401, 'The token is not valid yet.');
    if (c.typ !== undefined && c.typ !== 'Bearer') throw new TokenRefused(401, 'The token is not an access token.');
    return c;
  }
}
