import { STATUS_CODES } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { FigmaRateLimitError } from '@ci/core';
import type { Account } from './accounts.js';
import { isOrgToken, type OrgToken } from './api-tokens.js';
import { atLeast, requiredRole } from './roles.js';

/** How the caller proved it may change state. Recorded with every audit entry it causes. */
export type Principal = 'admin_token' | 'loopback' | 'pdi_signature' | 'channels_signature' | 'session' | 'read_token' | 'org_token';

/**
 * The path as the router sees it (find-my-way decodes it with decodeURI before matching). Role and allow-list checks use
 * it, so `/api/member%73` cannot pass as an unknown route while being served as `/api/members` (T9).
 */
export function routedPath(url: string): string {
  const path = url.split('?')[0]!;
  try {
    return decodeURI(path);
  } catch {
    throw httpError(400, 'Malformed URL encoding.');
  }
}

export interface GuardConfig {
  /** CI_ADMIN_TOKEN. Empty = local mode: only loopback clients may change state. */
  adminToken: string;
  /** CI_READ_TOKEN. Empty = reads are open (K1b, docs/READ-TOKEN-K1B-PLAN.md); set, every read needs it or the admin token. */
  readToken: string;
  /** CI_ALLOWED_HOSTS: extra Host header values (with or without port). */
  allowedHosts: string[];
  /** CI_ALLOWED_ORIGINS: extra browser origins allowed to change state. */
  allowedOrigins: string[];
  /** CI_AUTH_MODE: `token` (default) or `accounts`, where people log in and their role decides (docs/ACCOUNTS-PLAN.md). */
  mode?: 'token' | 'accounts';
  /** Accounts mode: the account behind the request's session cookie. */
  session?: (req: FastifyRequest) => Promise<Account | undefined>;
  /** Accounts mode: the organization token a secret is (docs/plan-wielodostepnosc.md, step 6). */
  orgToken?: (secret: string) => OrgToken | undefined;
  /** The local beta walkthrough (CI_BETA_LOCAL=1, loopback only): `/api/dev/*` is open, like a login page. */
  devOpen?: boolean;
}

declare module 'fastify' {
  interface FastifyRequest {
    principal: Principal | null;
    /** The logged-in person (accounts mode). */
    account: Account | null;
    /** The organization token the request came with: it reads that organization's workspaces only. */
    orgToken: OrgToken | null;
  }
}

const list = (v: string | undefined) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);
export const guardConfigFromEnv = (env = process.env): GuardConfig => ({
  adminToken: env.CI_ADMIN_TOKEN ?? '',
  readToken: env.CI_READ_TOKEN ?? '',
  allowedHosts: list(env.CI_ALLOWED_HOSTS),
  allowedOrigins: list(env.CI_ALLOWED_ORIGINS),
});

/** An error the problem handler renders with its status, detail and headers. */
export const httpError = (statusCode: number, detail: string, headers?: Record<string, string>) => Object.assign(new Error(detail), { statusCode, headers });

const hostnameOf = (host: string) => (host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : (host.split(':')[0] ?? host)).toLowerCase();
const isLoopbackName = (name: string) => name === 'localhost' || name.endsWith('.localhost') || name === '[::1]' || /^127(\.\d{1,3}){3}$/.test(name);
const isLoopbackIp = (ip: string) => ip === '::1' || /^(::ffff:)?127(\.\d{1,3}){3}$/.test(ip);
const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

const sameSecret = (given: string, expected: string) => given.length === expected.length && timingSafeEqual(Buffer.from(given), Buffer.from(expected));
const bearerOf = (req: FastifyRequest) => {
  const auth = req.headers.authorization ?? '';
  return auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
};
/** Reads reachable without the read token: liveness for monitors, and the OAuth redirect a browser follows without headers. */
const OPEN_READS = new Set(['/api/health', '/api/connections/atlassian/callback', '/api/auth/me', '/api/beta']);
/** Changes anyone may send: the beta application form (validated, rate limited and stored for an operator only). */
const PUBLIC_WRITES = new Set(['/api/beta/apply', '/api/beta/confirm']);
/**
 * Reads sent as POST because their input is a whole text: the task pre-check (`POST /check`, per workspace too). The
 * read token suffices and a session needs only the Viewer role; nothing is stored. The Origin is still checked, since
 * a browser sends it with any POST and a check may spend the workspace's AI budget.
 */
const READ_POSTS = /^\/api(?:\/w\/[^/]+)?\/check$/;
const isReadPost = (req: FastifyRequest) => req.method === 'POST' && READ_POSTS.test(routedPath(req.url));
/**
 * Reads by a machine that signs each request with a secret it shares with this server (the suite console's connections
 * summary, suite-connections.ts) or sends a suite service account's token (a story's criteria for DI Quality,
 * suite-criteria.ts). The route checks the signature or the token itself, like the webhooks, so the guard asks for no
 * read token or session and no Host: the caller is a service, not a browser, and may use an internal address. Only GET
 * (and the HEAD Fastify adds to it); any other method goes through the guard as usual.
 */
const MACHINE_READS = new Set(['/api/suite/connections', '/api/suite/criteria', '/api/suite/model-connection/models', '/api/suite/model-connection/status']);
/**
 * The console's check of the organization's model (suite-model.ts): a POST signed like the reads above, over its body
 * too; it changes nothing here (one short request to the organization's gateway, nothing kept).
 */
const MACHINE_POSTS = new Set(['/api/suite/model-connection/check']);
/** AN12 step 5: a story for the agent factory, read with a person's `tf login` token (suite-stories.ts). */
const MACHINE_READ_PREFIXES = ['/api/suite/stories/'];
const isMachineRead = (req: FastifyRequest) => {
  const path = routedPath(req.url);
  if (req.method === 'POST') return MACHINE_POSTS.has(path);
  return (req.method === 'GET' || req.method === 'HEAD') && (MACHINE_READS.has(path) || MACHINE_READ_PREFIXES.some((p) => path.startsWith(p)));
};
/** Accounts mode: reachable without a session, so a browser can log in. */
const LOGIN_READS = new Set([...OPEN_READS, '/api/auth/login', '/api/auth/suite/login', '/api/auth/suite/callback']);

/**
 * Host check against DNS rebinding, Origin check against CSRF, the admin
 * token for every state-changing API call and, when set, the read token
 * (or the admin token) for every read. Webhooks have their own secret.
 */
export function registerGuards(app: FastifyInstance, cfg: GuardConfig) {
  const hosts = new Set(cfg.allowedHosts.map((h) => h.toLowerCase()));
  const origins = new Set(cfg.allowedOrigins.map((o) => o.toLowerCase().replace(/\/$/, '')));
  app.decorateRequest('principal', null);
  app.decorateRequest('account', null);
  app.decorateRequest('orgToken', null);
  const accounts = cfg.mode === 'accounts';

  const checkOrigin = (req: FastifyRequest, host: string) => {
    const origin = req.headers.origin?.toLowerCase();
    if (!origin || origin === 'null') return;
    let o: URL | undefined;
    try {
      o = new URL(origin);
    } catch {
      /* rejected below */
    }
    const originOk = !!o && (origins.has(origin) || o.host === host || (isLoopbackName(o.hostname) && isLoopbackName(hostnameOf(host))));
    if (!originOk) throw httpError(403, `Origin "${origin}" may not change data here. Add it to CI_ALLOWED_ORIGINS.`);
  };

  /** Accounts mode: machines with a bearer token, people with a session and a role strong enough for the route. */
  const accountsGuard = async (req: FastifyRequest, host: string) => {
    const mutating = MUTATING.has(req.method) && !isReadPost(req);
    const given = bearerOf(req);
    if (given || req.headers.authorization) {
      if (cfg.adminToken && sameSecret(given, cfg.adminToken)) {
        req.principal = 'admin_token';
        return;
      }
      if (!mutating && cfg.readToken && sameSecret(given, cfg.readToken) && requiredRole(req.method, routedPath(req.url)) === 'viewer') {
        req.principal = 'read_token';
        return;
      }
      const org = isOrgToken(given) ? cfg.orgToken?.(given) : undefined;
      if (org?.scope === 'read' && !mutating && requiredRole(req.method, routedPath(req.url)) === 'viewer') {
        req.principal = 'org_token';
        req.orgToken = org;
        return;
      }
      throw httpError(401, 'This token is not valid for this request.', { 'www-authenticate': 'Bearer realm="ci"' });
    }
    const account = await cfg.session?.(req);
    if (!account) {
      if (!mutating && LOGIN_READS.has(routedPath(req.url))) return;
      throw httpError(401, 'Log in first.');
    }
    if (MUTATING.has(req.method)) {
      const origin = req.headers.origin;
      if (!origin || origin === 'null') throw httpError(403, 'Origin header required: changes with a session come only from the app in a browser.');
      checkOrigin(req, host);
      // The app says which organization it shows; after a switch in another tab, a change there would land in the wrong one.
      const shown = req.headers['x-ci-organization'];
      const route = routedPath(req.url);
      if (typeof shown === 'string' && shown !== account.orgId && route !== '/api/session/organization' && route !== '/api/auth/logout') {
        throw httpError(409, 'This session is now in another organization. Reload the page.');
      }
    }
    const need = requiredRole(req.method, routedPath(req.url));
    if (!atLeast(account.role, need)) throw httpError(403, `This needs the ${need} role.`);
    req.account = account;
    req.principal = 'session';
  };

  app.addHook('onRequest', async (req) => {
    if (!req.url.startsWith('/api/') || req.url.startsWith('/api/webhooks/') || /^\/api\/w\/[^/]+\/webhooks\//.test(req.url)) return;
    if (isMachineRead(req)) return;
    // The platform's health check calls the service under its own address (e.g. *.onrender.com), not the public
    // domain in CI_ALLOWED_HOSTS. Health is a read of no data, open to everyone already, so no Host check.
    if (req.method === 'GET' && req.url.split('?')[0] === '/api/health') return;
    const host = (req.headers.host ?? '').toLowerCase();
    const hostOk = hosts.has(host) || hosts.has(hostnameOf(host)) || isLoopbackName(hostnameOf(host)) || (!hosts.size && (accounts || !!(cfg.adminToken || cfg.readToken)));
    if (!hostOk) throw httpError(403, `Host "${host}" is not allowed. Add it to CI_ALLOWED_HOSTS.`);
    if (req.method === 'POST' && PUBLIC_WRITES.has(routedPath(req.url))) return checkOrigin(req, host);
    if (cfg.devOpen && req.url.startsWith('/api/dev/')) {
      if (MUTATING.has(req.method)) checkOrigin(req, host);
      // A session, if any, still says who is asking (the local login replaces it).
      if (accounts) req.account = (await cfg.session?.(req)) ?? null;
      return;
    }
    if (accounts) return accountsGuard(req, host);
    const readPost = isReadPost(req);
    if (readPost) checkOrigin(req, host);
    if (!MUTATING.has(req.method) || readPost) {
      const given = bearerOf(req);
      // A read with the admin token says so, for what only an admin may see (e.g. the webhook URLs with their secret).
      if (cfg.adminToken && given && sameSecret(given, cfg.adminToken)) {
        req.principal = 'admin_token';
        return;
      }
      if (!cfg.readToken || OPEN_READS.has(routedPath(req.url))) return;
      if (given && (sameSecret(given, cfg.readToken) || (!!cfg.adminToken && sameSecret(given, cfg.adminToken)))) return;
      throw httpError(401, 'Reading requires a token (Authorization: Bearer …): the CI_READ_TOKEN or the admin token of this server.', { 'www-authenticate': 'Bearer realm="ci"' });
    }

    checkOrigin(req, host);

    if (cfg.adminToken) {
      const given = bearerOf(req);
      if (!given || !sameSecret(given, cfg.adminToken)) throw httpError(401, 'This change requires the admin token (Authorization: Bearer …).', { 'www-authenticate': 'Bearer realm="ci"' });
      req.principal = 'admin_token';
    } else if (isLoopbackIp(req.ip)) {
      req.principal = 'loopback';
    } else {
      throw httpError(401, 'Changes from other machines are disabled. Set CI_ADMIN_TOKEN on the server and use it as a bearer token.');
    }
  });
}

/** The person acting. A display name sent by the client (X-CI-Actor, URL-encoded), not an identity: the principal is what authorizes. */
export function actorOf(req: FastifyRequest, body?: { by?: string; decidedBy?: string } | null) {
  // With a session the account is the actor; what the client claims is ignored.
  if (req.account) return req.account.name.slice(0, 80);
  let header = '';
  const raw = req.headers['x-ci-actor'];
  if (typeof raw === 'string') {
    try {
      header = decodeURIComponent(raw);
    } catch {
      header = raw;
    }
  }
  return (header.trim() || body?.by?.trim() || body?.decidedBy?.trim() || 'anonymous').slice(0, 80);
}

const GENERIC_5XX = 'An unexpected error occurred. Details are in the server log.';

const send = (reply: FastifyReply, req: FastifyRequest, status: number, detail: string, extra: Record<string, unknown> = {}) =>
  reply
    .status(status)
    .type('application/problem+json')
    .send({ type: 'about:blank', title: STATUS_CODES[status] ?? 'Error', status, detail, instance: req.url.split('?')[0], ...extra });

/** Every API error as RFC 9457 problem+json; 5xx never reveal internals. */
export function registerProblemHandler(app: FastifyInstance) {
  app.setErrorHandler((err: FastifyError & { headers?: Record<string, string> }, req, reply) => {
    if (err.validation) {
      const errors = err.validation.map((v) => {
        const p = v.params as { missingProperty?: string; additionalProperty?: string };
        const extra = p.missingProperty ?? p.additionalProperty;
        return { field: `${v.instancePath}${extra ? `/${extra}` : ''}` || '/', message: v.message ?? 'invalid' };
      });
      return send(reply, req, 422, `Invalid ${err.validationContext ?? 'request'}: ${errors.map((e) => `${e.field} ${e.message}`).join('; ')}`, { errors });
    }
    if (err instanceof FigmaRateLimitError) {
      const { retryAfterMs, rateLimitType, planTier, endpoint } = err as FigmaRateLimitError;
      req.log.warn({ retryAfterMs, rateLimitType, planTier, endpoint }, err.message);
      if (retryAfterMs !== undefined) reply.header('retry-after', String(Math.ceil(retryAfterMs / 1000)));
      return send(reply, req, 429, 'Figma API rate limit exceeded. Please retry later.');
    }
    const status = err.statusCode && err.statusCode >= 400 && err.statusCode < 600 ? err.statusCode : 500;
    if (status >= 500) req.log.error(err);
    if (err.headers) reply.headers(err.headers);
    return send(reply, req, status, status >= 500 ? GENERIC_5XX : err.message);
  });
}

export const notFound = (req: FastifyRequest, reply: FastifyReply) => send(reply, req, 404, `No API route ${req.method} ${req.url.split('?')[0]}`);
