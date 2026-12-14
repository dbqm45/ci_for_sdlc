import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp, type AppOptions } from '../src/app.js';
import { DEFAULT_ATLASSIAN_SCOPES, type ConnectConfig } from '../src/connections.js';
import { DEFAULT_CRITERIA_CLIENTS, ServiceTokenVerifier, TokenRefused, criteriaClients, criteriaOf } from '../src/suite-criteria.js';
import type { SuiteLoginConfig } from '../src/suite-login.js';

// A story's criteria for DI Quality (step Q4 of dbqm45/qa-platform docs/plan-quality-service.pl.md): a machine read with
// the access token of a suite service account, checked against a fake identity service (discovery and JWKS). The claims
// have the shape di-identity's realm gives a client_credentials token of di-quality for the audience di-definition.

const ISSUER = 'http://localhost:8180/realms/suite';
const suite: SuiteLoginConfig = { issuer: ISSUER, clientId: 'di-definition', clientSecret: 'dummy-suite-secret', organization: 'acme' };
const connect: ConnectConfig = { mode: 'token', publicUrl: 'http://localhost:4317', atlassian: { clientId: '', clientSecret: '', scopes: DEFAULT_ATLASSIAN_SCOPES } };

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
const jwt = (key: KeyObject, claims: Record<string, unknown>, header: Record<string, unknown> = { alg: 'RS256', typ: 'JWT', kid: 'k1' }) => {
  const input = `${b64(header)}.${b64(claims)}`;
  return `${input}.${sign('sha256', Buffer.from(input), key).toString('base64url')}`;
};

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const stranger = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;

/** A client_credentials token of `azp`'s service account with `roles` of di-definition. */
const service = (azp = 'di-quality', roles = ['items-reader'], extra: Record<string, unknown> = {}) => {
  const now = Math.floor(Date.now() / 1000);
  return {
    iss: ISSUER,
    aud: ['di-definition', 'di-identity'],
    azp,
    typ: 'Bearer',
    iat: now,
    exp: now + 300,
    sub: '7c1e0000-0000-4000-8000-00000000000a',
    client_id: azp,
    preferred_username: `service-account-${azp}`,
    scope: 'profile',
    resource_access: { 'di-definition': { roles }, 'di-identity': { roles: ['applications-reader'] } },
    ...extra,
  };
};

const fetches: string[] = [];
let identityDown = false;
function fakeIdentity() {
  const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      fetches.push(url);
      if (identityDown) throw new TypeError('fetch failed');
      if (url === `${ISSUER}/.well-known/openid-configuration`) return reply({ issuer: ISSUER, jwks_uri: `${ISSUER}/protocol/openid-connect/certs` });
      if (url === `${ISSUER}/protocol/openid-connect/certs`) return reply({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' }] });
      return new Response('not found', { status: 404 });
    }),
  );
}

type App = Awaited<ReturnType<typeof buildApp>>;
let dir: string;
let running: App | undefined;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ci-suite-criteria-'));
  vi.stubEnv('CI_DISABLE_SCHEDULE', 'true');
  vi.stubEnv('CI_SUITE_CRITERIA_CLIENTS', '');
  fetches.length = 0;
  identityDown = false;
  fakeIdentity();
});
afterEach(async () => {
  await running?.app.close();
  running = undefined;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

const start = async (opts: Partial<AppOptions> = {}) =>
  (running = await buildApp({ dataDir: dir, adminToken: 'dummy-admin-token', readToken: 'dummy-read-token', allowedHosts: ['ci.example.com'], allowedOrigins: [], connect, suite, ...opts }));

const URL_OK = '/api/suite/criteria?organization=acme&key=PAY-123';
// The caller is a service on the suite's internal network: another Host, no read token.
const get = (app: App, url: string, token?: string, method: 'GET' | 'POST' = 'GET') =>
  app.app.inject({ method, url, headers: { host: 'di-definition:4317', ...(token !== undefined && { authorization: `Bearer ${token}` }) } });

describe('GET /api/suite/criteria', () => {
  it("gives a story's criteria as AC-1…AC-n to DI Quality's service account, without a read token or an allowed Host", async () => {
    const app = await start();
    const res = await get(app, URL_OK, jwt(privateKey, service()));
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const body = res.json();
    expect(body).toMatchObject({ organization: 'acme', workspace: 'default', key: 'PAY-123', type: 'story', title: 'Save payment method', url: 'http://localhost:4317/#/item/PAY-123' });
    expect(Object.keys(body).sort()).toEqual(['criteria', 'key', 'organization', 'title', 'type', 'url', 'workspace']);
    expect(body.criteria).toHaveLength(10);
    expect(body.criteria[0]).toEqual({ id: 'AC-1', text: 'The user enters card number, expiry date and CVV and clicks "Save card"' });
    expect(body.criteria.map((c: { id: string }) => c.id)).toEqual(Array.from({ length: 10 }, (_, i) => `AC-${i + 1}`));
    // The same workspace named explicitly.
    expect((await get(app, `${URL_OK}&workspace=default`, jwt(privateKey, service()))).json().key).toBe('PAY-123');
  });

  it('reads the keys once and keeps them', async () => {
    const app = await start();
    await get(app, URL_OK, jwt(privateKey, service()));
    await get(app, URL_OK, jwt(privateKey, service()));
    // An unknown key id does not refetch the keys within five minutes.
    await get(app, URL_OK, jwt(privateKey, service(), { alg: 'RS256', kid: 'other' }));
    expect(fetches.filter((u) => u.endsWith('/certs'))).toHaveLength(1);
  });

  it.each([
    ['no token', undefined],
    ['not a JWT', 'dummy-token'],
    ['another key', jwt(stranger, service())],
    ['another issuer', jwt(privateKey, service('di-quality', ['items-reader'], { iss: 'https://evil.example/realms/suite' }))],
    ['another audience', jwt(privateKey, service('di-quality', ['items-reader'], { aud: ['di-identity'] }))],
    ['expired', jwt(privateKey, service('di-quality', ['items-reader'], { exp: Math.floor(Date.now() / 1000) - 3600 }))],
    ['not valid yet', jwt(privateKey, service('di-quality', ['items-reader'], { nbf: Math.floor(Date.now() / 1000) + 3600 }))],
    ['an ID token', jwt(privateKey, service('di-quality', ['items-reader'], { typ: 'ID' }))],
    ['not RS256', jwt(privateKey, service(), { alg: 'HS256', kid: 'k1' })],
  ])('refuses %s with a 401', async (_name, token) => {
    const app = await start();
    const res = await get(app, URL_OK, token);
    expect(res.statusCode).toBe(401);
    expect(res.headers['www-authenticate']).toBe('Bearer');
    expect(JSON.stringify(res.json())).not.toContain('Save payment method');
  });

  it.each([
    ["a person's token", { client_id: undefined, preferred_username: 'ola.test' }],
    ["an agent's token", { kind: 'agent' }],
    ['another application', service('di-release')],
    ['a service account without the role', service('di-quality', ['viewer'])],
  ])('refuses %s with a 403', async (_name, claims) => {
    const app = await start();
    const c = 'iss' in claims ? claims : { ...service(), ...claims };
    const res = await get(app, URL_OK, jwt(privateKey, c));
    expect(res.statusCode).toBe(403);
    expect(JSON.stringify(res.json())).not.toContain('Save payment method');
  });

  it('lets the applications of CI_SUITE_CRITERIA_CLIENTS read', async () => {
    const app = await start({ suiteCriteriaClients: ['di-release'] });
    expect((await get(app, URL_OK, jwt(privateKey, service('di-release')))).statusCode).toBe(200);
    expect((await get(app, URL_OK, jwt(privateKey, service()))).statusCode).toBe(403);
  });

  it('answers 404 for another organization, an unknown workspace or item, and 400 for a bad parameter', async () => {
    const app = await start();
    const token = jwt(privateKey, service());
    expect((await get(app, '/api/suite/criteria?organization=globex&key=PAY-123', token)).statusCode).toBe(404);
    expect((await get(app, `${URL_OK}&workspace=other`, token)).statusCode).toBe(404);
    expect((await get(app, '/api/suite/criteria?organization=acme&key=PAY-999', token)).statusCode).toBe(404);
    expect((await get(app, '/api/suite/criteria?organization=Acme!&key=PAY-123', token)).statusCode).toBe(400);
    expect((await get(app, `${URL_OK}&workspace=No_Such`, token)).statusCode).toBe(400);
    expect((await get(app, '/api/suite/criteria?organization=acme&key=../x', token)).statusCode).toBe(400);
    expect((await get(app, '/api/suite/criteria?organization=acme', token)).statusCode).toBe(400);
  });

  it('checks the token before the parameters', async () => {
    const app = await start();
    expect((await get(app, '/api/suite/criteria?organization=globex&key=PAY-123')).statusCode).toBe(401);
  });

  it('does not exist without the suite configured', async () => {
    vi.stubEnv('CI_SUITE_ISSUER', '');
    vi.stubEnv('CI_SUITE_CLIENT_SECRET', '');
    vi.stubEnv('CI_SUITE_ORGANIZATION', '');
    const app = await start({ suite: undefined });
    expect((await get(app, URL_OK, jwt(privateKey, service()))).statusCode).toBe(404);
  });

  it('answers 503 when the identity service cannot be reached', async () => {
    identityDown = true;
    const app = await start();
    const res = await get(app, URL_OK, jwt(privateKey, service()));
    expect(res.statusCode).toBe(503);
    expect(res.headers['retry-after']).toBe('60');
  });

  it('leaves any other method to the guard', async () => {
    const app = await start();
    expect((await get(app, URL_OK, jwt(privateKey, service()), 'POST')).statusCode).toBe(403);
  });
});

describe('criteria helpers', () => {
  it('reads the allowed applications from the environment', () => {
    expect(criteriaClients({})).toEqual(DEFAULT_CRITERIA_CLIENTS);
    expect(criteriaClients({ CI_SUITE_CRITERIA_CLIENTS: ' di-quality, di-release ' })).toEqual(['di-quality', 'di-release']);
    expect(() => criteriaClients({ CI_SUITE_CRITERIA_CLIENTS: 'di-quality,Bad Client' })).toThrow(/CI_SUITE_CRITERIA_CLIENTS/);
  });

  it('numbers ungrouped criteria and keeps grouped ones', () => {
    expect(criteriaOf({ acceptanceCriteria: ['The card is saved.', 'An error is shown.'] }).map((c) => c.id)).toEqual(['AC-1', 'AC-2']);
    expect(criteriaOf({ acceptanceCriteria: [], acScenarios: [{ id: 'AC-7', format: 'gwt', text: 'Given a card' }] })).toEqual([{ id: 'AC-7', text: 'Given a card' }]);
  });

  it('refetches the keys for an unknown key id after five minutes', async () => {
    let now = Date.now();
    const verifier = new ServiceTokenVerifier(suite, ['di-quality'], () => now);
    await expect(verifier.check(`Bearer ${jwt(stranger, service(), { alg: 'RS256', kid: 'k2' })}`)).rejects.toBeInstanceOf(TokenRefused);
    await expect(verifier.check(`Bearer ${jwt(stranger, service(), { alg: 'RS256', kid: 'k2' })}`)).rejects.toBeInstanceOf(TokenRefused);
    expect(fetches.filter((u) => u.endsWith('/certs'))).toHaveLength(1);
    now += 6 * 60_000;
    await expect(verifier.check(`Bearer ${jwt(privateKey, { ...service(), iat: Math.floor(now / 1000), exp: Math.floor(now / 1000) + 300 })}`)).resolves.toBe('di-quality');
    await expect(verifier.check(`Bearer ${jwt(stranger, service(), { alg: 'RS256', kid: 'k2' })}`)).rejects.toBeInstanceOf(TokenRefused);
    expect(fetches.filter((u) => u.endsWith('/certs'))).toHaveLength(2);
  });
});
