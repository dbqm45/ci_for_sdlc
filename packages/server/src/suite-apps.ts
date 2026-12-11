import { checkIssuer, type SuiteLoginConfig } from './suite-login.js';

/**
 * The suite's app switcher (di-contract 0.38.0, `applications.schema.json`): the applications of one person in the
 * installation's suite organization, from the suite's identity service, `GET <issuer origin>/api/suite/applications
 * ?organization=<alias>&sub=<person>` with DI Definition's own service token (client credentials of
 * CI_SUITE_CLIENT_ID/CI_SUITE_CLIENT_SECRET; role di-identity:applications-reader from di-identity's configure). The
 * identity API shares the issuer's host, so nothing comes from a request. A list is kept 5 minutes, a failure 1 minute;
 * a failure is logged with its reason (never a token or a value from the answer) and the page shows no menu.
 */

export interface SuiteApp {
  app: string;
  name: string;
  url: string | null;
  access: boolean;
}
export interface SuiteAppsList {
  organization: string;
  applications: SuiteApp[];
}
export interface SuiteAppsOptions {
  fetch?: typeof fetch;
  now?: () => number;
  log?: (reason: string) => void;
}

const TIMEOUT_MS = 3000;
const MAX_BYTES = 64 * 1024;
export const SUITE_APPS_CACHE_MS = 5 * 60_000;
export const SUITE_APPS_FAILURE_MS = 60_000;
const DISCOVERY_MS = 60 * 60_000;
const TOKEN_MARGIN_MS = 30_000;
const MAX_PEOPLE = 500;
const SUB = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ORGANIZATION = /^[a-z0-9][a-z0-9-]{0,62}$/;
const APP_ID = /^[a-z][a-z0-9-]{1,40}$/;
const GENERATED_AT = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$/;
const APP_URL = /^(https:\/\/[A-Za-z0-9.-]+(:[0-9]{1,5})?|http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:[0-9]{1,5})?)(\/[A-Za-z0-9._~/-]*)?$/;
const APP_KEYS = ['access', 'app', 'name', 'url'];
const LIST_KEYS = ['applications', 'generated_at', 'organization'];

class SuiteAppsError extends Error {}

const keysAre = (v: Record<string, unknown>, keys: string[]) => Object.keys(v).sort().join() === keys.join();
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The answer checked against the contract's applications schema (0.38.0); throws naming the first broken rule. */
export function parseApplications(v: unknown): SuiteAppsList {
  if (!isRecord(v) || !keysAre(v, LIST_KEYS)) throw new SuiteAppsError('the applications list has other fields than the contract');
  if (typeof v.organization !== 'string' || !ORGANIZATION.test(v.organization)) throw new SuiteAppsError('organization breaks the contract');
  if (typeof v.generated_at !== 'string' || !GENERATED_AT.test(v.generated_at)) throw new SuiteAppsError('generated_at breaks the contract');
  if (!Array.isArray(v.applications) || v.applications.length > 30) throw new SuiteAppsError('applications is not a list of at most 30');
  const applications = v.applications.map((a, i): SuiteApp => {
    const bad = (what: string) => new SuiteAppsError(`applications[${i}].${what} breaks the contract`);
    if (!isRecord(a) || !keysAre(a, APP_KEYS)) throw new SuiteAppsError(`applications[${i}] has other fields than the contract`);
    if (typeof a.app !== 'string' || !APP_ID.test(a.app)) throw bad('app');
    if (typeof a.name !== 'string' || a.name.length < 1 || [...a.name].length > 60) throw bad('name');
    if (a.url !== null && (typeof a.url !== 'string' || [...a.url].length > 300 || !APP_URL.test(a.url))) throw bad('url');
    if (typeof a.access !== 'boolean') throw bad('access');
    return { app: a.app, name: a.name, url: a.url as string | null, access: a.access };
  });
  return { organization: v.organization, applications };
}

export class SuiteApps {
  private readonly http: typeof fetch;
  private readonly now: () => number;
  private readonly log: (reason: string) => void;
  readonly applicationsUrl: string;
  private readonly cache = new Map<string, { value: SuiteAppsList | null; until: number }>();
  private discovery?: { tokenEndpoint: string; at: number };
  private token?: { value: string; until: number };

  constructor(
    private readonly cfg: Pick<SuiteLoginConfig, 'issuer' | 'clientId' | 'clientSecret'>,
    opts: SuiteAppsOptions = {},
  ) {
    checkIssuer(cfg.issuer);
    this.http = opts.fetch ?? ((...a) => fetch(...a));
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? (() => {});
    this.applicationsUrl = `${new URL(cfg.issuer).origin}/api/suite/applications`;
  }

  /** The person's list in that organization, or null (not a member, a bad sub or alias, or a failure). Never throws. */
  async forPerson(organization: string, sub: string): Promise<SuiteAppsList | null> {
    if (!ORGANIZATION.test(organization) || !SUB.test(sub)) return null;
    const key = `${organization}\n${sub}`;
    const hit = this.cache.get(key);
    if (hit && this.now() < hit.until) return hit.value;
    let value: SuiteAppsList | null = null;
    let ttl = SUITE_APPS_CACHE_MS;
    try {
      value = await this.fetchList(organization, sub);
    } catch (e) {
      ttl = SUITE_APPS_FAILURE_MS;
      this.log(e instanceof SuiteAppsError ? e.message : `${(e as Error)?.name ?? 'error'}: the identity service is not reachable`);
    }
    if (this.cache.size >= MAX_PEOPLE) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(key, { value, until: this.now() + ttl });
    return value;
  }

  private async request(url: string, init: RequestInit = {}) {
    const res = await this.http(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS), headers: { accept: 'application/json', ...(init.headers as Record<string, string>) } });
    const text = await res.text();
    if (Buffer.byteLength(text) > MAX_BYTES) throw new SuiteAppsError(`${new URL(url).pathname} answered more than ${MAX_BYTES} bytes`);
    const json = () => {
      try {
        return JSON.parse(text) as unknown;
      } catch {
        throw new SuiteAppsError(`${new URL(url).pathname} answered something other than JSON`);
      }
    };
    return { status: res.status, ok: res.ok, json };
  }

  private async tokenEndpoint(): Promise<string> {
    if (this.discovery && this.now() - this.discovery.at < DISCOVERY_MS) return this.discovery.tokenEndpoint;
    const res = await this.request(`${this.cfg.issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`);
    if (!res.ok) throw new SuiteAppsError(`the identity service's metadata answered HTTP ${res.status}`);
    const meta = res.json();
    if (!isRecord(meta) || meta.issuer !== this.cfg.issuer) throw new SuiteAppsError('the identity service names another issuer');
    if (typeof meta.token_endpoint !== 'string' || !meta.token_endpoint.startsWith(`${new URL(this.cfg.issuer).origin}/`)) throw new SuiteAppsError('the identity service gave no token endpoint of its own');
    this.discovery = { tokenEndpoint: meta.token_endpoint, at: this.now() };
    return meta.token_endpoint;
  }

  private async accessToken(): Promise<string> {
    if (this.token && this.now() < this.token.until) return this.token.value;
    const res = await this.request(await this.tokenEndpoint(), {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: this.cfg.clientId, client_secret: this.cfg.clientSecret }).toString(),
    });
    if (!res.ok) throw new SuiteAppsError(`the token endpoint answered HTTP ${res.status}`);
    const body = res.json();
    if (!isRecord(body) || typeof body.access_token !== 'string' || !body.access_token) throw new SuiteAppsError('the token endpoint sent no access token');
    const seconds = typeof body.expires_in === 'number' && body.expires_in > 0 ? body.expires_in : 60;
    this.token = { value: body.access_token, until: this.now() + Math.max(0, seconds * 1000 - TOKEN_MARGIN_MS) };
    return this.token.value;
  }

  private async fetchList(organization: string, sub: string): Promise<SuiteAppsList | null> {
    const url = `${this.applicationsUrl}?${new URLSearchParams({ organization, sub })}`;
    const ask = async () => this.request(url, { headers: { authorization: `Bearer ${await this.accessToken()}` } });
    let res = await ask();
    // A token the identity service no longer takes (restarted, key rotated): one more try with a new one.
    if (res.status === 401) {
      this.token = undefined;
      res = await ask();
    }
    if (res.status === 404) return null; // not a member of that organization
    if (!res.ok) throw new SuiteAppsError(`the applications list answered HTTP ${res.status}`);
    const list = parseApplications(res.json());
    if (list.organization !== organization) throw new SuiteAppsError('the applications list is for another organization');
    return list;
  }
}
