import { createHmac, timingSafeEqual } from 'node:crypto';
import { checkRequest, createGatewayAnalyzer, detectModels, isGatewayModel, judgeAnswer, reasonOfStatus, type AiEffort, type GatewayProtocol, type GatewayReason, type SemanticAnalyzer } from '@ci/core';
import { GatewayFetchError, gatewayFetch } from './gateway-fetch.js';
import { checkIssuer, type SuiteLoginConfig } from './suite-login.js';

/**
 * The organization's model (AN14 step 3, di-contract 0.40.0 `model-connection.schema.json`, decision DS5).
 *
 * - **Reading.** The organization's admin sets the connection in the suite's Admin Console; DI Identity keeps it (address,
 *   authentication, protocol, chosen models; never a key). DI Definition reads it with its own service token (role
 *   di-identity:model-connection-reader), `GET <issuer origin>/api/suite/model-connection?organization=<alias>`, kept 5
 *   minutes; 404 = the organization set none, so the installation's own AI settings stay (CI_AI_* and the keys).
 * - **Calling.** With a connection, DI Definition itself calls the gateway (`gatewayFetch`), with the suite token of its
 *   model client (CI_SUITE_MODEL_CLIENT_ID/_SECRET: no role; each organization's token is asked with
 *   `scope=model-gateway-<alias>`, audience `di-model-gateway:<alias>` (plus the shared `di-model-gateway` until step 8f
 *   of DI Identity's plan), kept apart per organization, and `invalid_scope` means no token and no call; never its own
 *   service token, which has roles in other suite services) or with its key (CI_AI_GATEWAY_KEY, never a provider's key).
 * - **Console routes.** `GET <MODEL_PATH>/models`, `POST <MODEL_PATH>/check` and `GET <MODEL_PATH>/status`, each with
 *   `?organization=<alias>`, signed by the console with CI_SUITE_MODEL_SECRET (X-DI-Timestamp, X-DI-Signature: v1=hex
 *   HMAC-SHA256 over "<timestamp>.<METHOD>.<path with query>.<body>", 5 minutes). Without the secret they do not exist.
 */
export const MODEL_PATH = '/api/suite/model-connection';
export const MODEL_ROUTES = [`${MODEL_PATH}/models`, `${MODEL_PATH}/check`, `${MODEL_PATH}/status`];
/** Console requests per client address and minute (a check is one gateway call). */
export const SUITE_MODEL_PER_MINUTE = 30;
const MIN_SECRET_LENGTH = 32;
const SIGNATURE_TOLERANCE_SECONDS = 300;
const ORGANIZATION = /^[a-z0-9][a-z0-9-]{0,62}$/;
const STAMP = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$/;
const BASE_URL = /^(?!.*\/v1$)(https:\/\/[A-Za-z0-9.-]+(:[0-9]{1,5})?|http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:[0-9]{1,5})?)(\/[A-Za-z0-9._~-]+)*$/;
const APP_ID = /^[a-z][a-z0-9-]{1,40}$/;
/** How long a read connection (or "none set") is used before it is read again. */
export const MODEL_CONNECTION_CACHE_MS = 5 * 60_000;
/** After a failed read, the next try waits this long (the last known answer is used meanwhile). */
export const MODEL_CONNECTION_FAILURE_MS = 60_000;
const IDENTITY_TIMEOUT_MS = 5000;
const IDENTITY_MAX_BYTES = 256 * 1024;
const TOKEN_MARGIN_MS = 30_000;
/** Limits of the gateway calls: the list, the console's check, and an analysis (long answers, up to 16k tokens). */
export const GATEWAY_LIMITS = { list: { timeoutMs: 10_000, maxBytes: 2 * 1024 * 1024 }, check: { timeoutMs: 55_000, maxBytes: 256 * 1024 }, analysis: { timeoutMs: 10 * 60_000, maxBytes: 4 * 1024 * 1024 } };

export interface Person {
  name: string;
  id: string;
}
export interface Listing {
  at: string;
  outcome: 'listed' | 'failed';
  reason?: GatewayReason;
  protocol: GatewayProtocol | null;
  models: string[];
  via?: string;
}
export interface Check {
  model: string;
  at: string;
  outcome: 'passed' | 'failed';
  reason?: GatewayReason;
  latency_ms?: number;
  answered_by?: string;
  via?: string;
  by?: Person;
}
export interface ModelConnection {
  organization: string;
  base_url: string;
  auth: 'suite_token' | 'app_key';
  protocol: GatewayProtocol | null;
  default_model: string | null;
  fast_model: string | null;
  listing?: Listing;
  updated_at: string;
}
export interface ModelStatus {
  app: string;
  source: 'suite' | 'env' | 'none';
  ai: 'on' | 'off';
  reason?: GatewayReason;
  key: 'present' | 'missing' | 'not_needed';
  model?: string;
  updated_at?: string;
}

/** The installation's settings for the organization's model, from the environment. */
export interface SuiteModelSettings {
  /** CI_SUITE_MODEL_SECRET: the console's routes exist only with it. */
  secret?: string;
  /** CI_AI_GATEWAY_KEY: the key for a gateway with `auth: app_key`. */
  gatewayKey?: string;
  /** CI_SUITE_MODEL_CLIENT_ID (default `<CI_SUITE_CLIENT_ID>-model`) and its secret, for `auth: suite_token`. */
  modelClientId: string;
  modelClientSecret?: string;
  /** CI_AI_GATEWAY_ALLOW_PRIVATE=1: a gateway may be in a private network (and on http://localhost). */
  allowPrivate: boolean;
}

/** The settings from the environment; a short secret, or one equal to the connections summary's, stops the start. */
export function suiteModelSettings(env: Record<string, string | undefined>, clientId = 'di-definition'): SuiteModelSettings {
  const secret = env.CI_SUITE_MODEL_SECRET?.trim() || undefined;
  if (secret && secret.length < MIN_SECRET_LENGTH) throw new Error(`CI_SUITE_MODEL_SECRET must be at least ${MIN_SECRET_LENGTH} characters (e.g. openssl rand -hex 32).`);
  if (secret && secret === env.CI_SUITE_CONNECTIONS_SECRET?.trim()) throw new Error('CI_SUITE_MODEL_SECRET must differ from CI_SUITE_CONNECTIONS_SECRET: each console route has its own secret.');
  const allow = env.CI_AI_GATEWAY_ALLOW_PRIVATE?.trim();
  if (allow && allow !== '1' && allow !== '0') throw new Error('CI_AI_GATEWAY_ALLOW_PRIVATE must be 1 or 0.');
  const modelClientId = env.CI_SUITE_MODEL_CLIENT_ID?.trim() || `${clientId}-model`;
  if (!APP_ID.test(modelClientId)) throw new Error(`CI_SUITE_MODEL_CLIENT_ID must be a suite client id, not "${modelClientId}".`);
  return {
    ...(secret && { secret }),
    ...(env.CI_AI_GATEWAY_KEY?.trim() && { gatewayKey: env.CI_AI_GATEWAY_KEY.trim() }),
    modelClientId,
    ...(env.CI_SUITE_MODEL_CLIENT_SECRET?.trim() && { modelClientSecret: env.CI_SUITE_MODEL_CLIENT_SECRET.trim() }),
    allowPrivate: allow === '1',
  };
}

/** Null when the console signed the request with the secret; else why not, never echoing what was sent. */
export function modelSignatureProblem(secret: string, timestamp: string | undefined, method: string, pathWithQuery: string, body: string, signature: string | undefined, now: Date): string | null {
  if (!timestamp || !/^\d{1,12}$/.test(timestamp)) return 'Missing or invalid X-DI-Timestamp';
  if (Math.abs(now.getTime() / 1000 - Number(timestamp)) > SIGNATURE_TOLERANCE_SECONDS) return 'The signature timestamp is too old or in the future';
  const expected = `v1=${createHmac('sha256', secret).update(`${timestamp}.${method}.${pathWithQuery}.${body}`).digest('hex')}`;
  if (!signature || signature.length !== expected.length || !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return 'Invalid X-DI-Signature';
  return null;
}

export const stamp = (at: Date = new Date()) => at.toISOString().replace(/\.\d{3}Z$/, 'Z');
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isProtocol = (v: unknown): v is GatewayProtocol | null => v === null || v === 'openai' || v === 'anthropic';

class ModelConnectionError extends Error {}

/** The connection as DI Identity sends it, checked for the fields DI Definition uses; throws naming the first bad one. */
export function parseConnection(v: unknown, organization: string): ModelConnection {
  const bad = (what: string) => new ModelConnectionError(`the model connection's ${what} breaks the contract`);
  if (!isRecord(v)) throw bad('shape');
  if (v.organization !== organization) throw new ModelConnectionError('the model connection is for another organization');
  if (typeof v.base_url !== 'string' || v.base_url.length > 300 || !BASE_URL.test(v.base_url)) throw bad('base_url');
  if (v.auth !== 'suite_token' && v.auth !== 'app_key') throw bad('auth');
  if (!isProtocol(v.protocol)) throw bad('protocol');
  if (v.default_model !== null && !isGatewayModel(v.default_model)) throw bad('default_model');
  if (v.fast_model !== null && !isGatewayModel(v.fast_model)) throw bad('fast_model');
  if (typeof v.updated_at !== 'string' || !STAMP.test(v.updated_at)) throw bad('updated_at');
  let listing: Listing | undefined;
  if (v.listing !== undefined) {
    const l = v.listing;
    if (!isRecord(l) || (l.outcome !== 'listed' && l.outcome !== 'failed') || !isProtocol(l.protocol) || !Array.isArray(l.models) || !l.models.every(isGatewayModel) || typeof l.at !== 'string') throw bad('listing');
    listing = { at: l.at, outcome: l.outcome, protocol: l.protocol, models: l.models as string[] };
  }
  return { organization, base_url: v.base_url, auth: v.auth, protocol: v.protocol, default_model: v.default_model as string | null, fast_model: v.fast_model as string | null, ...(listing && { listing }), updated_at: v.updated_at };
}

/**
 * A client-credentials token of one suite client, kept until shortly before it expires. With `scope` the token is asked
 * for that scope only (`model-gateway-<alias>`: audience `di-model-gateway:<alias>`); DI Identity answers `invalid_scope`
 * when the organization has none, and then there is no token.
 */
export class ClientToken {
  private discovery?: { tokenEndpoint: string; at: number };
  private token?: { value: string; until: number };
  constructor(
    private readonly issuer: string,
    private readonly clientId: string,
    private readonly clientSecret: string,
    private readonly http: typeof fetch,
    private readonly now: () => number,
    private readonly scope?: string,
  ) {}

  reset() {
    this.token = undefined;
  }

  async get(): Promise<string> {
    if (this.token && this.now() < this.token.until) return this.token.value;
    const res = await readJson(this.http, await this.tokenEndpoint(), {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: this.clientId, client_secret: this.clientSecret, ...(this.scope && { scope: this.scope }) }).toString(),
    });
    if (res.status !== 200) {
      const error = res.status === 400 ? errorOf(res.text) : undefined;
      const scope = this.scope ? ` (scope ${this.scope})` : '';
      throw new ModelConnectionError(error === 'invalid_scope' ? `the token endpoint answered invalid_scope for ${this.clientId}${scope}: the organization has no model gateway scope` : `the token endpoint answered HTTP ${res.status} for ${this.clientId}${scope}`);
    }
    const body = res.json();
    if (!isRecord(body) || typeof body.access_token !== 'string' || !body.access_token) throw new ModelConnectionError('the token endpoint sent no access token');
    const seconds = typeof body.expires_in === 'number' && body.expires_in > 0 ? body.expires_in : 60;
    this.token = { value: body.access_token, until: this.now() + Math.max(0, seconds * 1000 - TOKEN_MARGIN_MS) };
    return this.token.value;
  }

  private async tokenEndpoint(): Promise<string> {
    if (this.discovery && this.now() - this.discovery.at < 60 * 60_000) return this.discovery.tokenEndpoint;
    const res = await readJson(this.http, `${this.issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`);
    if (res.status !== 200) throw new ModelConnectionError(`the identity service's metadata answered HTTP ${res.status}`);
    const meta = res.json();
    if (!isRecord(meta) || meta.issuer !== this.issuer) throw new ModelConnectionError('the identity service names another issuer');
    if (typeof meta.token_endpoint !== 'string' || !meta.token_endpoint.startsWith(`${new URL(this.issuer).origin}/`)) throw new ModelConnectionError('the identity service gave no token endpoint of its own');
    this.discovery = { tokenEndpoint: meta.token_endpoint, at: this.now() };
    return meta.token_endpoint;
  }
}

async function readJson(http: typeof fetch, url: string, init: RequestInit = {}) {
  const res = await http(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(IDENTITY_TIMEOUT_MS), headers: { accept: 'application/json', ...(init.headers as Record<string, string>) } });
  const text = await res.text();
  if (Buffer.byteLength(text) > IDENTITY_MAX_BYTES) throw new ModelConnectionError(`${new URL(url).pathname} answered more than ${IDENTITY_MAX_BYTES} bytes`);
  return {
    status: res.status,
    text,
    json: () => {
      try {
        return JSON.parse(text) as unknown;
      } catch {
        throw new ModelConnectionError(`${new URL(url).pathname} answered something other than JSON`);
      }
    },
  };
}

/** The OAuth `error` code of an error answer, if it has a plain one (never its description). */
function errorOf(text: string): string | undefined {
  try {
    const v = JSON.parse(text) as unknown;
    return isRecord(v) && typeof v.error === 'string' && /^[a-z_]{1,40}$/.test(v.error) ? v.error : undefined;
  } catch {
    return undefined;
  }
}

/** What an analysis uses: the organization's gateway, the installation's own settings, or no AI (and why). */
export type ModelChoice =
  | { source: 'suite'; analyzer: SemanticAnalyzer; model: string; updatedAt: string }
  | { source: 'suite'; off: GatewayReason | 'unknown'; note: string; updatedAt?: string }
  | { source: 'env' };

export interface SuiteModelOptions {
  /** Requests to the identity service (token, connection). */
  fetch?: typeof fetch;
  /** Requests to the gateway; default `gatewayFetch` with the settings' private-network rule. */
  gatewayFetch?: (limits: { timeoutMs: number; maxBytes: number }) => typeof fetch;
  now?: () => number;
  log?: (reason: string) => void;
}

export class SuiteModel {
  readonly app: string;
  readonly organization: string;
  readonly connectionUrl: string;
  private readonly http: typeof fetch;
  private readonly now: () => number;
  private readonly log: (reason: string) => void;
  private readonly makeGatewayFetch: (limits: { timeoutMs: number; maxBytes: number }) => typeof fetch;
  private readonly serviceToken: ClientToken;
  private readonly modelToken?: ClientToken;
  /** The last answer read (`null` = none set) and until when it is used without asking again. */
  private known?: { value: ModelConnection | null; until: number };
  private retryAt = 0;
  /** The other organizations' connections (step 5 of docs/plan-wielodostepnosc.md), each read on its own. */
  private readonly others = new Map<string, SuiteModel>();

  constructor(
    private readonly suite: Pick<SuiteLoginConfig, 'issuer' | 'clientId' | 'clientSecret' | 'organization'>,
    readonly settings: SuiteModelSettings,
    private readonly opts: SuiteModelOptions = {},
    /** Internal: the installation's own connection, whose service token another organization's connection shares. */
    root?: SuiteModel,
  ) {
    checkIssuer(suite.issuer);
    this.app = suite.clientId;
    this.organization = suite.organization;
    this.http = opts.fetch ?? ((...a) => fetch(...a));
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? (() => {});
    this.makeGatewayFetch = opts.gatewayFetch ?? ((limits) => gatewayFetch({ allowPrivate: settings.allowPrivate, ...limits }));
    this.connectionUrl = `${new URL(suite.issuer).origin}${MODEL_PATH}?${new URLSearchParams({ organization: suite.organization })}`;
    this.serviceToken = root?.serviceToken ?? new ClientToken(suite.issuer, suite.clientId, suite.clientSecret, this.http, this.now);
    // The model client's token is the organization's own: asked for its gateway's scope, never shared with another.
    if (settings.modelClientSecret) this.modelToken = new ClientToken(suite.issuer, settings.modelClientId, settings.modelClientSecret, this.http, this.now, `model-gateway-${suite.organization}`);
  }

  /**
   * The connection of the suite organization `alias`: this one for its own, otherwise one with the same service token
   * that reads `alias`'s answer and its own model token (scope `model-gateway-<alias>`). `CI_AI_GATEWAY_KEY` belongs to the installation's own organization only, so
   * another organization's `app_key` gateway stays off (decision 7).
   */
  forOrganization(alias: string): SuiteModel {
    if (alias === this.organization) return this;
    let other = this.others.get(alias);
    if (!other) {
      other = new SuiteModel({ ...this.suite, organization: alias }, { ...this.settings, gatewayKey: undefined }, this.opts, this);
      this.others.set(alias, other);
    }
    return other;
  }

  /**
   * The organization's connection: from the cache, or read again (`fresh`: the console just changed it). `undefined`
   * when it was never read successfully and cannot be read now. A failure keeps the last known answer.
   */
  async connection(fresh = false): Promise<ModelConnection | null | undefined> {
    const t = this.now();
    if (!fresh && this.known && t < this.known.until) return this.known.value;
    if (!fresh && t < this.retryAt) return this.known?.value;
    try {
      const value = await this.read();
      this.known = { value, until: t + MODEL_CONNECTION_CACHE_MS };
      this.retryAt = 0;
      return value;
    } catch (e) {
      this.retryAt = t + MODEL_CONNECTION_FAILURE_MS;
      this.log(e instanceof ModelConnectionError ? e.message : `${(e as Error)?.name ?? 'error'}: the identity service is not reachable`);
      return this.known?.value;
    }
  }

  private async read(): Promise<ModelConnection | null> {
    const ask = async () => readJson(this.http, this.connectionUrl, { headers: { authorization: `Bearer ${await this.serviceToken.get()}` } });
    let res = await ask();
    if (res.status === 401) {
      this.serviceToken.reset();
      res = await ask();
    }
    if (res.status === 404) return null;
    if (res.status !== 200) throw new ModelConnectionError(`the model connection answered HTTP ${res.status}`);
    return parseConnection(res.json(), this.organization);
  }

  /** How the gateway is authenticated, or why it cannot be. */
  private credential(conn: ModelConnection): { get: () => Promise<{ kind: 'key' | 'token'; value: string }> } | { missing: string } {
    if (conn.auth === 'app_key') {
      const key = this.settings.gatewayKey;
      return key ? { get: async () => ({ kind: 'key' as const, value: key }) } : { missing: 'CI_AI_GATEWAY_KEY is not set' };
    }
    const token = this.modelToken;
    return token ? { get: async () => ({ kind: 'token' as const, value: await token.get() }) } : { missing: `CI_SUITE_MODEL_CLIENT_SECRET (the secret of ${this.settings.modelClientId}) is not set` };
  }

  private headers(cred: { kind: 'key' | 'token'; value: string }): Record<string, string> {
    // A key also goes as x-api-key (the Anthropic API's header); a suite token only as a bearer.
    return { authorization: `Bearer ${cred.value}`, ...(cred.kind === 'key' && { 'x-api-key': cred.value }), 'anthropic-version': '2023-06-01', accept: 'application/json' };
  }

  /** What an analysis uses now. Never throws. */
  async choice(effort?: AiEffort): Promise<ModelChoice> {
    const conn = await this.connection();
    if (conn === undefined) return { source: 'suite', off: 'unknown', note: "AI review skipped: the suite's identity service cannot be reached to read the organization's model; nothing is sent to a model until it can." };
    if (conn === null || !conn.default_model || !conn.protocol) return { source: 'env' };
    const off = this.offReason(conn);
    if (off) return { source: 'suite', off: off.reason, note: `AI review skipped: ${off.text}.`, updatedAt: conn.updated_at };
    const cred = this.credential(conn) as { get: () => Promise<{ kind: 'key' | 'token'; value: string }> };
    const analyzer = createGatewayAnalyzer({
      baseUrl: conn.base_url,
      protocol: conn.protocol,
      model: conn.default_model,
      ...(conn.fast_model && { fastModel: conn.fast_model }),
      ...(effort && { effort }),
      credential: cred.get,
      fetch: this.makeGatewayFetch(GATEWAY_LIMITS.analysis),
    });
    return { source: 'suite', analyzer, model: conn.default_model, updatedAt: conn.updated_at };
  }

  /** Why the organization's model cannot be used by this application, if it cannot (status `ai: off`). */
  private offReason(conn: ModelConnection): { reason: GatewayReason; text: string } | undefined {
    const cred = this.credential(conn);
    if ('missing' in cred) return { reason: 'no_key', text: `the organization's model gateway needs a credential DI Definition does not have (${cred.missing})` };
    if (conn.listing?.outcome === 'listed' && conn.default_model && !conn.listing.models.includes(conn.default_model)) return { reason: 'model_not_listed', text: `the organization's model ${conn.default_model} is no longer on its gateway's list` };
    return undefined;
  }

  /** The console's "Read the model list": `GET <base>/v1/models` through the gateway. */
  async list(): Promise<Listing | { unavailable: number; message: string }> {
    const conn = await this.connection(true);
    if (conn === undefined) return { unavailable: 503, message: "The suite's identity service cannot be reached." };
    if (conn === null) return { unavailable: 409, message: 'The organization has no model connection.' };
    const failed = (reason: GatewayReason): Listing => ({ at: stamp(new Date(this.now())), outcome: 'failed', reason, protocol: null, models: [], via: this.app });
    const cred = this.credential(conn);
    if ('missing' in cred) return failed('no_key');
    try {
      const res = await this.makeGatewayFetch(GATEWAY_LIMITS.list)(`${conn.base_url}/v1/models`, { headers: this.headers(await cred.get()) });
      if (!res.ok) return failed(reasonOfStatus(res.status, false));
      let value: unknown;
      try {
        value = await res.json();
      } catch {
        return failed('unknown_protocol');
      }
      const detected = detectModels(value);
      if (!detected) return failed('unknown_protocol');
      return { at: stamp(new Date(this.now())), outcome: 'listed', protocol: detected.protocol, models: detected.models, via: this.app };
    } catch (e) {
      return failed(this.reasonOf(e));
    }
  }

  /** The console's "Check the model": one short request whose answer must follow a JSON schema; nothing is kept. */
  async check(model: string, by: Person): Promise<Check | { unavailable: number; message: string }> {
    const conn = await this.connection(true);
    if (conn === undefined) return { unavailable: 503, message: "The suite's identity service cannot be reached." };
    if (conn === null) return { unavailable: 409, message: 'The organization has no model connection.' };
    if (!conn.protocol) return { unavailable: 409, message: 'The model list has not been read yet, so the protocol is not known.' };
    const started = this.now();
    const done = (fields: Omit<Check, 'model' | 'at' | 'via' | 'by' | 'latency_ms'>, timed = true): Check => ({
      model,
      at: stamp(new Date(started)),
      ...fields,
      ...(timed && { latency_ms: Math.min(600_000, Math.max(0, Math.round(this.now() - started))) }),
      via: this.app,
      by,
    });
    const cred = this.credential(conn);
    if ('missing' in cred) return done({ outcome: 'failed', reason: 'no_key' }, false);
    try {
      const req = checkRequest(conn.protocol, model);
      const res = await this.makeGatewayFetch(GATEWAY_LIMITS.check)(`${conn.base_url}${req.path}`, { method: 'POST', headers: { ...this.headers(await cred.get()), 'content-type': 'application/json' }, body: JSON.stringify(req.body) });
      if (!res.ok) return done({ outcome: 'failed', reason: reasonOfStatus(res.status, true) });
      let value: unknown;
      try {
        value = await res.json();
      } catch {
        return done({ outcome: 'failed', reason: 'invalid_answer' });
      }
      return done(judgeAnswer(conn.protocol, model, value));
    } catch (e) {
      return done({ outcome: 'failed', reason: this.reasonOf(e) });
    }
  }

  /** The application's AI state for the console; `ownAi` = what the installation's own settings give. */
  async status(ownAi: { model?: string } | undefined): Promise<ModelStatus | { unavailable: number; message: string }> {
    const conn = await this.connection(true);
    if (conn === undefined) return { unavailable: 503, message: "The suite's identity service cannot be reached." };
    const keyOf = (c: ModelConnection | null): ModelStatus['key'] => (c?.auth === 'suite_token' ? 'not_needed' : this.settings.gatewayKey ? 'present' : c ? 'missing' : 'not_needed');
    if (conn === null || !conn.default_model || !conn.protocol) {
      const own = ownAi ? { source: 'env' as const, ai: 'on' as const, ...(ownAi.model && isGatewayModel(ownAi.model) && { model: ownAi.model }) } : { source: 'none' as const, ai: 'off' as const };
      return { app: this.app, ...own, key: keyOf(conn), ...(conn && { updated_at: conn.updated_at }) };
    }
    const off = this.offReason(conn);
    return { app: this.app, source: 'suite', ai: off ? 'off' : 'on', ...(off && { reason: off.reason }), key: keyOf(conn), model: conn.default_model, updated_at: conn.updated_at };
  }

  private reasonOf(e: unknown): GatewayReason {
    if (e instanceof GatewayFetchError) return e.reason;
    // The model client's token could not be had from the identity service: not the gateway's doing.
    if (e instanceof ModelConnectionError) return 'other';
    if ((e as Error)?.name === 'TimeoutError') return 'timeout';
    return 'unreachable';
  }
}

export const isOrganization = (v: unknown): v is string => typeof v === 'string' && ORGANIZATION.test(v);
export const isPerson = (v: unknown): v is Person =>
  isRecord(v) && Object.keys(v).sort().join() === 'id,name' && typeof v.name === 'string' && v.name.length >= 1 && v.name.length <= 120 && typeof v.id === 'string' && v.id.length >= 1 && v.id.length <= 255;
