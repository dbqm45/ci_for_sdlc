import { createHmac } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp, type AppOptions } from '../src/app.js';
import { DEFAULT_ATLASSIAN_SCOPES, type ConnectConfig } from '../src/connections.js';
import { DEFAULT_SETTINGS, Store, type Settings } from '../src/store.js';
import { placesOf, suiteConnectionsSecret, summarizeConnections, type WorkspaceSources } from '../src/suite-connections.js';
import type { SuiteLoginConfig } from '../src/suite-login.js';
import { startAccounts } from './accounts-helpers.js';

// The connections summary for the suite console (di-contract 0.29.0, pinned at 0.32.0, README.md, Konfiguracja): a signed machine read
// of what DI Definition has stored about its tools, for the one suite organization the installation is linked to.

const SECRET = 'dummy-suite-connections-secret-0123456789';
const suite: SuiteLoginConfig = { issuer: 'http://localhost:8180/realms/suite', clientId: 'di-definition', clientSecret: 'dummy-suite-secret', organization: 'acme' };
const tokenConnect: ConnectConfig = { mode: 'token', publicUrl: 'http://localhost:4317', atlassian: { clientId: '', clientSecret: '', scopes: DEFAULT_ATLASSIAN_SCOPES } };
const oauthConnect: ConnectConfig = { mode: 'oauth', publicUrl: 'http://localhost:4317', atlassian: { clientId: 'dummy-client', clientSecret: 'dummy-client-secret', scopes: DEFAULT_ATLASSIAN_SCOPES } };

const contract = (name: string) => JSON.parse(readFileSync(fileURLToPath(new URL(`./fixtures/di-contract/0.32.0/${name}`, import.meta.url)), 'utf8'));
const validate = new Ajv2020({ allErrors: true, strict: false }).compile(contract('connections-summary.schema.json'));

const sign = (url: string, opts: { secret?: string; ts?: number } = {}) => {
  const ts = String(opts.ts ?? Math.floor(Date.now() / 1000));
  return { 'x-di-timestamp': ts, 'x-di-signature': `v1=${createHmac('sha256', opts.secret ?? SECRET).update(`${ts}.${url}`).digest('hex')}` };
};

type App = Awaited<ReturnType<typeof buildApp>>;
let dir: string;
let running: App | undefined;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ci-suite-conn-'));
  vi.stubEnv('CI_DISABLE_SCHEDULE', 'true');
  vi.stubEnv('JIRA_API_TOKEN', 'dummy-jira-api-token');
  vi.stubEnv('CONFLUENCE_API_TOKEN', undefined);
  vi.stubEnv('FIGMA_TOKEN', 'dummy-figma-token');
  vi.stubEnv('CI_SUITE_CONNECTIONS_SECRET', '');
});
afterEach(async () => {
  await running?.app.close();
  running = undefined;
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const live = (patch: (s: Settings) => void = () => undefined): Settings => {
  const s = structuredClone(DEFAULT_SETTINGS);
  s.mode = 'live';
  s.integrations.jira = { ...s.integrations.jira, enabled: true, baseUrl: 'https://acme.atlassian.net', email: 'jira-bot@acme.example', projectKey: 'PAY' };
  s.integrations.confluence = { enabled: true, baseUrl: 'https://acme.atlassian.net/wiki', email: 'jira-bot@acme.example', spaceKeys: ['ENG', 'OPS'] };
  s.integrations.figma = { enabled: true, fileKeys: ['fileA', 'fileB', 'fileC'] };
  patch(s);
  return s;
};

/** Settings and the last successful analysis of the `default` workspace, written before the server starts. */
async function seed(settings: Settings, analyzedAt = '2026-12-01T09:56:00.123Z') {
  const store = new Store(dir);
  await store.init();
  await store.saveSettings(settings);
  await store.saveSnapshot({ analyzedAt, entities: {}, claims: {}, items: {} });
}

const tokenApp = (opts: Partial<AppOptions> = {}) =>
  buildApp({ dataDir: dir, adminToken: 'dummy-admin-token', readToken: 'dummy-read-token', allowedHosts: ['ci.example.com'], allowedOrigins: [], connect: tokenConnect, suite, suiteConnections: { secret: SECRET }, ...opts });

const get = (app: App, url: string, headers: Record<string, string> = sign(url)) => app.app.inject({ method: 'GET', url, headers: { host: 'di-definition:4317', ...headers } });

describe('GET /api/suite/connections (di-contract 0.29.0)', () => {
  it('SC-01: without CI_SUITE_CONNECTIONS_SECRET the route does not exist; a short secret stops the start', async () => {
    running = await tokenApp({ suiteConnections: undefined });
    const url = '/api/suite/connections?organization=acme';
    expect((await get(running, url, { ...sign(url), authorization: 'Bearer dummy-read-token' })).statusCode).toBe(404);
    expect(suiteConnectionsSecret({})).toBeUndefined();
    expect(() => suiteConnectionsSecret({ CI_SUITE_CONNECTIONS_SECRET: 'too-short' })).toThrow(/at least 32/);
    expect(suiteConnectionsSecret({ CI_SUITE_CONNECTIONS_SECRET: ` ${SECRET} ` })).toBe(SECRET);
  });

  it('SC-02: a missing, wrong, old or other-path signature is 401 and says why without echoing it', async () => {
    running = await tokenApp();
    const url = '/api/suite/connections?organization=acme';
    const none = await get(running, url, {});
    expect(none.statusCode).toBe(401);
    expect(none.json().detail).toContain('X-DI-Timestamp');
    expect((await get(running, url, sign(url, { secret: 'another-secret-another-secret-0000' }))).statusCode).toBe(401);
    expect((await get(running, url, sign(url, { ts: Math.floor(Date.now() / 1000) - 301 }))).statusCode).toBe(401);
    // Signed for another organization, or for the path without its query: the signature covers the URL as received.
    expect((await get(running, url, sign('/api/suite/connections?organization=other'))).statusCode).toBe(401);
    expect((await get(running, url, sign('/api/suite/connections'))).statusCode).toBe(401);
    const bad = await get(running, url, { ...sign(url), 'x-di-signature': 'v1=00' });
    expect(bad.statusCode).toBe(401);
    expect(bad.json().detail).toBe('Invalid X-DI-Signature');
  });

  it('SC-03: an organization that is not an alias is 400 (after the signature)', async () => {
    running = await tokenApp();
    for (const q of ['', '?organization=', '?organization=Acme', '?organization=-acme', '?organization=a_b', `?organization=${'a'.repeat(64)}`, '?organization=acme&organization=acme']) {
      const url = `/api/suite/connections${q}`;
      expect((await get(running, url)).statusCode, q).toBe(400);
    }
  });

  it('SC-04: another organization, or none linked, gets no connections', async () => {
    await seed(live());
    running = await tokenApp();
    const url = '/api/suite/connections?organization=globex';
    const res = await get(running, url);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ app: 'di-definition', organization: 'globex', connections: [] });
    expect(validate(res.json()), JSON.stringify(validate.errors)).toBe(true);
    await running.app.close();
    running = await tokenApp({ suite: undefined });
    const acme = '/api/suite/connections?organization=acme';
    expect((await get(running, acme)).json().connections).toEqual([]);
  });

  it('SC-05: token mode — the linked organization gets each tool across its workspaces, schema-valid, without secrets', async () => {
    await seed(live((s) => (s.integrations.openapi = { enabled: true, specPath: '/srv/api/openapi.yaml' })));
    running = await tokenApp();
    // A second workspace with Jira only: one more place and project for Jira.
    const b = await running.workspaces.create('team-b', 'Team B', new Date().toISOString());
    await b.store.saveSettings(live((s) => {
      s.integrations.jira.projectKey = 'ops';
      s.integrations.confluence.enabled = false;
      s.integrations.figma.enabled = false;
    }));
    await b.store.saveSnapshot({ analyzedAt: '2026-12-01T10:05:00Z', entities: {}, claims: {}, items: {} });
    const url = '/api/suite/connections?organization=acme';
    const res = await get(running, url);
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const body = res.json();
    expect(validate(body), JSON.stringify(validate.errors)).toBe(true);
    expect(body.generated_at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    expect(body.connections).toEqual([
      { tool: 'jira', state: 'connected', scope: { count: 2, unit: 'projects' }, last_fetch_at: '2026-12-01T10:05:00Z', places: 2 },
      { tool: 'confluence', state: 'connected', scope: { count: 2, unit: 'spaces' }, last_fetch_at: '2026-12-01T09:56:00Z', places: 1 },
      { tool: 'figma', state: 'connected', scope: { count: 3, unit: 'files' }, last_fetch_at: '2026-12-01T09:56:00Z', places: 1 },
      { tool: 'openapi', state: 'connected', last_fetch_at: '2026-12-01T09:56:00Z', places: 1 },
    ]);
    const raw = res.body;
    for (const secret of ['dummy-jira-api-token', 'dummy-figma-token', 'atlassian.net', '@', '/srv/api', SECRET]) expect(raw).not.toContain(secret);
  });

  it('SC-06: a failed fetch is an error with a fixed text (never the message), a missing token is not connected', async () => {
    vi.stubEnv('FIGMA_TOKEN', '');
    await seed(live());
    running = await tokenApp();
    running.engine.state.lastError = 'GET https://acme.atlassian.net/rest/api/3/search/jql?jql=project%3DPAY → HTTP 401: {"message":"Client must be authenticated","user":"jira-bot@acme.example"}';
    const url = '/api/suite/connections?organization=acme';
    const res = await get(running, url);
    const body = res.json();
    expect(validate(body), JSON.stringify(validate.errors)).toBe(true);
    expect(body.connections).toEqual([
      { tool: 'jira', state: 'error', scope: { count: 1, unit: 'projects' }, last_fetch_at: '2026-12-01T09:56:00Z', error: 'The last fetch was refused (HTTP 401): check the token or the consent.', places: 1 },
      { tool: 'confluence', state: 'connected', scope: { count: 2, unit: 'spaces' }, last_fetch_at: '2026-12-01T09:56:00Z', places: 1 },
      { tool: 'figma', state: 'not_connected', places: 0 },
      { tool: 'openapi', state: 'not_connected', places: 0 },
    ]);
    expect(res.body).not.toContain('atlassian.net');
    expect(res.body).not.toContain('authenticated');
  });

  it('SC-07: token mode guard — no read token and an internal Host still reach the signature check; other methods do not', async () => {
    running = await tokenApp();
    const url = '/api/suite/connections?organization=acme';
    // Signed, without a bearer token, under a Host outside CI_ALLOWED_HOSTS: the route answers.
    expect((await get(running, url)).statusCode).toBe(200);
    // Unsigned: the route's own 401, not the read-token one.
    expect((await get(running, url, {})).json().detail).not.toContain('Reading requires a token');
    // A POST is not a machine read: the guard asks for the Host and the admin token as for any change.
    const post = await running.app.inject({ method: 'POST', url, headers: { host: 'ci.example.com', ...sign(url) } });
    expect(post.statusCode).toBe(401);
    expect(post.json().detail).toContain('admin token');
  });

  it('SC-08: accounts mode with one-click Atlassian — no session needed; connected_by and connected_at from the stored connection', async () => {
    vi.stubEnv('CI_ENCRYPTION_KEY', 'dummy-encryption-key');
    vi.stubEnv('JIRA_API_TOKEN', '');
    await seed(live((s) => (s.integrations.openapi = { enabled: true, specPath: '/srv/api/openapi.yaml' })));
    running = await startAccounts(dir, { connect: oauthConnect, suite, suiteConnections: { secret: SECRET } });
    const stored = { refreshToken: 'dummy-refresh-token', cloudId: 'c1', sites: [{ id: 'c1', name: 'Acme', url: 'https://acme.atlassian.net', scopes: [] }], connectedAt: '2026-11-03T12:00:00.000Z', connectedBy: 'Anna' };
    await running.store.updateConnections((all) => void (all.atlassian = stored));
    const url = '/api/suite/connections?organization=acme';
    expect((await get(running, url, {})).json().detail).toContain('X-DI-Timestamp'); // the route's check, not "Log in first"
    const res = await get(running, url);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(validate(body), JSON.stringify(validate.errors)).toBe(true);
    const who = { connected_by: 'Anna', connected_at: '2026-11-03T12:00:00Z', last_fetch_at: '2026-12-01T09:56:00Z', places: 1 };
    // No OpenAPI in accounts mode: a team's settings may not name files on the server.
    expect(body.connections).toEqual([
      { tool: 'jira', state: 'connected', scope: { count: 1, unit: 'projects' }, ...who },
      { tool: 'confluence', state: 'connected', scope: { count: 2, unit: 'spaces' }, ...who },
      { tool: 'figma', state: 'connected', scope: { count: 3, unit: 'files' }, last_fetch_at: '2026-12-01T09:56:00Z', places: 1 },
    ]);
    // A refused refresh: the consent expired.
    await running.store.updateConnections((all) => void (all.atlassian = { ...stored, lastError: 'Atlassian token endpoint → HTTP 400 (invalid_grant)' }));
    const expired = (await get(running, url)).json();
    expect(validate(expired), JSON.stringify(validate.errors)).toBe(true);
    expect(expired.connections[0]).toMatchObject({ tool: 'jira', state: 'expired', error: expect.stringContaining('reconnect') });
    for (const leak of ['dummy-refresh-token', 'atlassian.net', 'invalid_grant', '@']) expect(JSON.stringify(expired)).not.toContain(leak);
    // Nobody connected yet.
    await running.store.updateConnections((all) => void delete all.atlassian);
    expect((await get(running, url)).json().connections.slice(0, 2)).toEqual([
      { tool: 'jira', state: 'not_connected', places: 0 },
      { tool: 'confluence', state: 'not_connected', places: 0 },
    ]);
  });
});

describe('the summary rules', () => {
  const sources = (patch: Partial<WorkspaceSources> = {}): WorkspaceSources => ({ settings: live(), serverFiles: true, connectMode: 'token', lastFetchAt: '2026-12-01T09:00:00Z', ...patch });

  it('SC-09: a demo workspace reads no tool; a connection made by an e-mail shows no name', () => {
    expect(placesOf(sources({ settings: { ...live(), mode: 'demo' } }), { JIRA_API_TOKEN: 'x', FIGMA_TOKEN: 'x' })).toEqual([]);
    const atlassian = { mode: 'oauth' as const, configured: true, missing: [], callbackUrl: '', connected: true, sites: [], connectedAt: '2026-11-01T00:00:00Z', connectedBy: 'anna@acme.example' };
    const [jira] = placesOf(sources({ connectMode: 'oauth', atlassian }), {});
    expect(jira).toMatchObject({ tool: 'jira', state: 'connected', connectedAt: '2026-11-01T00:00:00Z' });
    expect(jira!.connectedBy).toBeUndefined();
  });

  it('SC-10: across workspaces the worst state wins, with its error; the first connection names who connected', () => {
    const out = summarizeConnections(
      [
        [{ tool: 'jira', state: 'connected', scopeKeys: ['PAY'], connectedBy: 'Bo', connectedAt: '2026-11-05T00:00:00Z', lastFetchAt: '2026-12-01T10:00:00Z' }],
        [{ tool: 'jira', state: 'expired', scopeKeys: ['PAY', 'OPS'], connectedBy: 'Anna', connectedAt: '2026-11-01T00:00:00Z', error: 'x'.repeat(300) }],
        [{ tool: 'jira', state: 'not_connected', scopeKeys: ['NOPE'] }],
      ],
      ['jira', 'figma'],
    );
    expect(out).toEqual([
      { tool: 'jira', state: 'expired', scope: { count: 2, unit: 'projects' }, connected_by: 'Anna', connected_at: '2026-11-01T00:00:00Z', last_fetch_at: '2026-12-01T10:00:00Z', error: 'x'.repeat(200), places: 2 },
      { tool: 'figma', state: 'not_connected', places: 0 },
    ]);
  });
});
