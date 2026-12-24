import { createHmac } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Identity as AccountIdentity } from '../src/accounts.js';
import type { SuiteLoginConfig } from '../src/suite-login.js';
import { MODEL_PATH, SuiteModel, type ModelChoice, type SuiteModelSettings } from '../src/suite-model.js';
import { ADA, browser, fakeAtlassian, login, removeDir, startAccounts, tempDir, type App, type Identity } from './accounts-helpers.js';

/**
 * pdi, the suite decisions and the AI model of each organization (docs/plan-wielodostepnosc.md, step 5): the readiness of
 * a change and the pdi queue belong to one organization, every organization of the suite reads its own model, and the
 * console sees only the connection of the organization it asks about. Every identity service and gateway is a fake.
 */
const BEA: Identity = { account_id: 'acc-bea', name: 'Bea Beta', email: 'bea@beta.example' };
const as = (p: Identity): AccountIdentity => ({ provider: 'atlassian', subject: p.account_id, name: p.name, email: p.email! });
const ISSUER = 'http://localhost:8180/realms/suite';
const SECRET = 'dummy-suite-model-secret-0123456789abcdef';
const suite = (organization: string): SuiteLoginConfig => ({ issuer: ISSUER, clientId: 'di-definition', clientSecret: 'dummy-suite-secret', organization });

// ------------------------------------------------------------------ a fake identity service with two organizations
let tokenRequests: string[] = [];
let connectionsRead: string[] = [];
let auth = 'suite_token';
const connectionOf = (organization: string) => ({
  organization,
  base_url: 'https://gateway.example.com',
  auth,
  protocol: 'anthropic',
  default_model: `${organization}-model`,
  fast_model: null,
  updated_at: '2026-12-24T09:00:00Z',
  updated_by: { name: 'Ola Nowak', id: '4f1c2a7e-0b1d-4c8e-9a51-2d3e4f5a6b7c' },
});
const identity: typeof fetch = async (input, init) => {
  const url = String(input);
  const reply = (status: number, v?: unknown) => new Response(v === undefined ? '' : JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
  if (url === `${ISSUER}/.well-known/openid-configuration`) return reply(200, { issuer: ISSUER, token_endpoint: `${ISSUER}/protocol/openid-connect/token` });
  if (url === `${ISSUER}/protocol/openid-connect/token`) {
    const client = new URLSearchParams(String(init?.body)).get('client_id') ?? '';
    tokenRequests.push(client);
    return reply(200, { access_token: `dummy-token-of-${client}`, expires_in: 300 });
  }
  const asked = new URL(url);
  if (asked.pathname === MODEL_PATH) {
    const organization = asked.searchParams.get('organization') ?? '';
    connectionsRead.push(organization);
    if ((init?.headers as Record<string, string>).authorization !== 'Bearer dummy-token-of-di-definition') return reply(403);
    return ['acme', 'beta'].includes(organization) ? reply(200, connectionOf(organization)) : reply(404);
  }
  return reply(599);
};
const settings: SuiteModelSettings = { secret: SECRET, modelClientId: 'di-definition-model', modelClientSecret: 'dummy-model-client-secret', gatewayKey: 'dummy-gateway-key', allowPrivate: false };
const modelOf = () => new SuiteModel(suite('acme'), settings, { fetch: identity });

// ------------------------------------------------------------------ the installation
let dir: string;
let app: App;
let fake: ReturnType<typeof fakeAtlassian>;
const saved = process.env.CI_DISABLE_SCHEDULE;
const start = (opts: Parameters<typeof startAccounts>[1] = {}) =>
  startAccounts(dir, { bootstrapEmail: ADA.email, operatorEmails: [ADA.email!], suite: suite('acme'), suiteModel: modelOf(), aiPlatform: false, ...opts });
const loginAs = async (who: Identity) => {
  fake.state.as = who;
  return (await login(app.app)).session!;
};
const get = (session: string, url: string) => app.app.inject({ method: 'GET', url, headers: browser(session) });
const send = (session: string, method: 'POST' | 'DELETE', url: string, payload?: object) => app.app.inject({ method, url, headers: browser(session), payload });
const platform = (name: string) => join(dir, 'workspaces', '_platform', name);
const readDoc = (name: string) => JSON.parse(readFileSync(platform(name), 'utf8')) as Record<string, unknown>[];

/** A second organization with its workspace and Bea as Owner; with `alias`, it is that organization of the suite. */
async function secondOrg(alias?: string) {
  const ada = await loginAs(ADA);
  const opened = (await send(ada, 'POST', '/api/orgs', { name: 'Beta', workspace: { id: 'beta' }, ownerEmail: BEA.email })).json() as { org: { id: string }; workspace: { id: string } };
  await app.accounts.admit(as(BEA), 'owner', opened.org.id);
  if (alias) {
    await app.app.close();
    writeFileSync(platform('orgs.json'), JSON.stringify(readDoc('orgs.json').map((o) => (o.id === opened.org.id ? { ...o, suite: alias } : o))));
    app = await start();
  }
  return { ada: await loginAs(ADA), bea: await loginAs(BEA), orgId: opened.org.id, workspace: opened.workspace.id };
}
const choiceIn = (workspace: string): Promise<ModelChoice> => app.workspaces.get(workspace)!.engine.suiteModel!();
const modelIn = async (workspace: string) => {
  const c = await choiceIn(workspace);
  return 'model' in c ? c.model : c;
};

beforeEach(async () => {
  dir = tempDir();
  process.env.CI_DISABLE_SCHEDULE = 'true';
  fake = fakeAtlassian();
  tokenRequests = [];
  connectionsRead = [];
  auth = 'suite_token';
  app = await start();
});
afterEach(async () => {
  await app.app.close();
  vi.unstubAllGlobals();
  removeDir(dir);
  if (saved === undefined) delete process.env.CI_DISABLE_SCHEDULE;
  else process.env.CI_DISABLE_SCHEDULE = saved;
});

describe('the model of each organization', () => {
  it('OP-01: one organization works as before: its workspaces use the model of CI_SUITE_ORGANIZATION', async () => {
    await loginAs(ADA);
    expect(await modelIn('default')).toBe('acme-model');
    expect(connectionsRead).toEqual(['acme']);
  });

  it('OP-02: every organization of the suite uses its own model, with one service token for all', async () => {
    const { workspace } = await secondOrg('beta');
    expect(await modelIn('default')).toBe('acme-model');
    expect(await modelIn(workspace)).toBe('beta-model');
    expect(connectionsRead.sort()).toEqual(['acme', 'beta']);
    expect(tokenRequests.filter((c) => c === 'di-definition'), 'the limits and the token are shared').toHaveLength(1);
  });

  it('OP-03: an organization without a suite alias keeps the installation settings', async () => {
    const { workspace } = await secondOrg();
    expect(await choiceIn(workspace)).toEqual({ source: 'env' });
    expect(connectionsRead).not.toContain('beta');
  });

  it("OP-04: CI_AI_GATEWAY_KEY is the default organization's: another organization's app_key gateway stays off", async () => {
    auth = 'app_key';
    const { workspace } = await secondOrg('beta');
    expect(await modelIn('default')).toBe('acme-model');
    const other = await choiceIn(workspace);
    expect(other).toMatchObject({ source: 'suite', off: 'no_key' });
    expect('note' in other && other.note).toMatch(/CI_AI_GATEWAY_KEY/);
  });
});

describe("the console sees only the asked organization's connection", () => {
  const sign = (method: string, url: string) => {
    const ts = String(Math.floor(Date.now() / 1000));
    return { 'x-di-timestamp': ts, 'x-di-signature': `v1=${createHmac('sha256', SECRET).update(`${ts}.${method}.${url}.`).digest('hex')}` };
  };
  const status = (organization: string) => {
    const url = `${MODEL_PATH}/status?organization=${organization}`;
    return app.app.inject({ method: 'GET', url, headers: { host: 'di-definition:4317', ...sign('GET', url) } });
  };

  it('OP-05: a known organization gets its own status; an unknown one what a foreign one gets today', async () => {
    await secondOrg('beta');
    connectionsRead = [];
    const beta = await status('beta');
    expect(beta.statusCode).toBe(200);
    expect(beta.json()).toMatchObject({ source: 'suite', ai: 'on', model: 'beta-model' });
    expect(connectionsRead).toEqual(['beta']);
    expect((await status('acme')).json()).toMatchObject({ model: 'acme-model' });
    expect((await status('globex')).statusCode).toBe(404);
    expect(connectionsRead).toEqual(['beta', 'acme']);
  });

  it('OP-06: with one organization the console works as before', async () => {
    await loginAs(ADA);
    expect((await status('acme')).json()).toMatchObject({ model: 'acme-model' });
    expect((await status('beta')).statusCode).toBe(404);
  });
});

describe('changes and the pdi queue of each organization', () => {
  /** Analyses `ws`, labels PAY-123 with `change:CHG-1` and analyses again. */
  const labelled = async (session: string, ws: string) => {
    const base = ws === 'default' ? '/api' : `/api/w/${ws}`;
    const w = app.workspaces.get(ws)!;
    await send(session, 'POST', `${base}/analyze`);
    const project = (await w.store.demoContext()) ?? w.engine.state.context!;
    project.requirements.find((r) => r.key === 'PAY-123')!.labels.push('change:CHG-1');
    await w.store.saveDemoContext(project);
    expect((await send(session, 'POST', `${base}/analyze`)).statusCode).toBe(200);
  };

  it('OP-07: the same CHG-1 in two organizations is two changes; each one sees only its own (step 9)', async () => {
    const { ada, bea, workspace } = await secondOrg('beta');
    await labelled(ada, 'default');
    await labelled(bea, workspace);
    const changes = (await get(ada, '/api/changes')).json() as { changes: { change: string; items: unknown[] }[] };
    expect(changes.changes.map((c) => [c.change, c.items.length])).toEqual([['CHG-1', 1]]);
    const theirs = (await get(bea, '/api/changes')).json() as { changes: { change: string; items: unknown[] }[] };
    expect(theirs.changes.map((c) => [c.change, c.items.length])).toEqual([['CHG-1', 1]]);
    expect((await get(bea, '/api/pdi')).statusCode).toBe(200);
    expect((await get(bea, '/api/suite/decisions')).statusCode).toBe(404);
  });
});
