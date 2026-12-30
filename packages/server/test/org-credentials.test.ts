import { generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Identity as AccountIdentity } from '../src/accounts.js';
import { buildApp } from '../src/app.js';
import { pdiSignature } from '../src/pdi.js';
import type { SuiteLoginConfig } from '../src/suite-login.js';
import { ADA, browser, fakeAtlassian, login, removeDir, startAccounts, tempDir, type App, type Identity } from './accounts-helpers.js';

/**
 * The credentials of one organization (docs/plan-wielodostepnosc.md, step 6): an organization's Admin issues its own
 * tokens (to read its workspaces, or to give DI Quality its criteria), a chat question names its organization, the
 * shared webhook secret is the first organization's, and the installation's admin token reads only the first
 * organization's workspaces (decision 8).
 */
const BEA: Identity = { account_id: 'acc-bea', name: 'Bea Beta', email: 'bea@beta.example' };
const MIA: Identity = { account_id: 'acc-mia', name: 'Mia Member', email: 'mia@example.com' };
const as = (p: Identity): AccountIdentity => ({ provider: 'atlassian', subject: p.account_id, name: p.name, email: p.email! });
const suite: SuiteLoginConfig = { issuer: 'http://localhost:8180/realms/suite', clientId: 'di-definition', clientSecret: 'dummy-suite-secret', organization: 'acme' };
const CHANNELS = 'dummy-channels-secret';
const WEBHOOK = 'dummy-webhook-secret';

let dir: string;
let app: App;
let fake: ReturnType<typeof fakeAtlassian>;
const saved = { schedule: process.env.CI_DISABLE_SCHEDULE, webhook: process.env.CI_WEBHOOK_SECRET };
const start = () =>
  startAccounts(dir, { bootstrapEmail: ADA.email, operatorEmails: [ADA.email!], suite, aiPlatform: false, adminToken: 'dummy-admin-token', allowedHosts: ['ci.example.com'], channels: { secret: CHANNELS } });
const loginAs = async (who: Identity) => {
  fake.state.as = who;
  return (await login(app.app)).session!;
};
const get = (session: string, url: string) => app.app.inject({ method: 'GET', url, headers: browser(session) });
const send = (session: string, method: 'POST' | 'DELETE', url: string, payload?: object) => app.app.inject({ method, url, headers: browser(session), payload });
const bearer = (method: 'GET' | 'POST' | 'DELETE', url: string, token: string, payload?: object) =>
  app.app.inject({ method, url, headers: { authorization: `Bearer ${token}`, host: 'ci.example.com' }, payload });
const platform = (name: string) => join(dir, 'workspaces', '_platform', name);
const readDoc = (name: string) => JSON.parse(readFileSync(platform(name), 'utf8')) as Record<string, unknown>[];

/** A second organization, the suite's `beta`, with its workspace and Bea as Owner. */
async function secondOrg() {
  const ada = await loginAs(ADA);
  const opened = (await send(ada, 'POST', '/api/orgs', { name: 'Beta', workspace: { id: 'beta' }, ownerEmail: BEA.email })).json() as { org: { id: string }; workspace: { id: string } };
  await app.accounts.admit(as(BEA), 'owner', opened.org.id);
  await app.app.close();
  writeFileSync(platform('orgs.json'), JSON.stringify(readDoc('orgs.json').map((o) => (o.id === opened.org.id ? { ...o, suite: 'beta' } : o))));
  app = await start();
  return { ada: await loginAs(ADA), bea: await loginAs(BEA), orgId: opened.org.id, workspace: opened.workspace.id };
}
const issue = async (session: string, scope: 'read' | 'criteria', name = 'DI Quality') => {
  const res = await send(session, 'POST', '/api/tokens', { name, scope });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as { token: { id: string; name: string; scope: string; createdAt: string; createdBy: string }; secret: string };
};
/** The first story of a workspace, as its organization's person sees it. */
const storyOf = async (session: string, workspace: string): Promise<string> =>
  (await get(session, `/api/w/${workspace}/analysis`)).json().items.find((i: { type: string }) => i.type === 'story').key;
const question = (item: string, extra: Record<string, unknown> = {}) => ({ id: `Ev${Math.random().toString(36).slice(2, 10)}`, platform: 'slack', item, text: 'Does this work offline?', author: { name: 'Ola', user: 'U012AB3CD' }, ...extra });
const ask = (body: object) => {
  const raw = JSON.stringify(body);
  const ts = String(Math.floor(Date.now() / 1000));
  return app.app.inject({ method: 'POST', url: '/api/webhooks/channels', headers: { 'content-type': 'application/json', 'x-di-timestamp': ts, 'x-di-signature': pdiSignature(CHANNELS, ts, raw) }, payload: raw });
};
/** The questions from a chat app on an item, as its organization's person sees it. */
const questionsIn = async (session: string, workspace: string, key: string) =>
  ((await get(session, `/api/w/${workspace}/items/${key}`)).json().item.findings as { origin: string }[]).filter((f) => f.origin === 'human');

beforeEach(async () => {
  dir = tempDir();
  process.env.CI_DISABLE_SCHEDULE = 'true';
  process.env.CI_WEBHOOK_SECRET = WEBHOOK;
  fake = fakeAtlassian();
  app = await start();
});
afterEach(async () => {
  await app.app.close();
  vi.unstubAllGlobals();
  removeDir(dir);
  for (const [k, v] of [['CI_DISABLE_SCHEDULE', saved.schedule], ['CI_WEBHOOK_SECRET', saved.webhook]] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe("an organization's tokens", () => {
  it('OC-01: one organization works as before: the admin token reads and changes its workspaces', async () => {
    expect((await bearer('GET', '/api/w/default/settings', 'dummy-admin-token')).statusCode).toBe(200);
    expect((await bearer('GET', '/api/workspaces', 'dummy-admin-token')).json().map((w: { id: string }) => w.id)).toEqual(['default']);
    expect((await bearer('POST', '/api/analyze', 'dummy-admin-token')).statusCode).toBe(200);
  });

  it('OC-02: an Admin issues a token, sees it listed without its secret, and only its hash is stored', async () => {
    const ada = await loginAs(ADA);
    const { token, secret } = await issue(ada, 'read', 'Support');
    expect(secret).toMatch(/^dit_[A-Za-z0-9_-]{43}$/);
    expect(token).toMatchObject({ name: 'Support', scope: 'read', createdBy: ADA.name });
    const listed = (await get(ada, '/api/tokens')).json() as Record<string, unknown>[];
    expect(listed).toEqual([expect.objectContaining({ id: token.id, name: 'Support', scope: 'read' })]);
    expect(JSON.stringify(listed)).not.toContain(secret);
    const stored = readFileSync(platform('api-tokens.json'), 'utf8');
    expect(stored).not.toContain(secret);
    expect(stored).not.toContain(secret.slice(4));
    expect(stored).toMatch(/"hash": ?"[0-9a-f]{64}"/);
    // A wrong scope or a missing name is refused.
    expect((await send(ada, 'POST', '/api/tokens', { name: 'x', scope: 'write' })).statusCode).toBe(422);
    expect((await send(ada, 'POST', '/api/tokens', { scope: 'read' })).statusCode).toBe(422);
    expect((await send(ada, 'POST', '/api/tokens', { name: '   ', scope: 'read' })).statusCode).toBe(400);
    // Issuing and revoking are in the organization's audit, never the secret.
    expect((await send(ada, 'DELETE', `/api/tokens/${token.id}`)).statusCode).toBe(204);
    const audit = JSON.stringify(await app.workspaces.default.store.auditLog());
    expect(audit).toContain('Support');
    expect(audit).not.toContain(secret);
  });

  it('OC-03: a member below Admin neither lists nor issues tokens', async () => {
    await app.accounts.admit(as(MIA), 'member');
    const mia = await loginAs(MIA);
    expect((await get(mia, '/api/tokens')).statusCode).toBe(403);
    expect((await send(mia, 'POST', '/api/tokens', { name: 'Mine', scope: 'read' })).statusCode).toBe(403);
  });

  it("OC-04: a read token reads its organization's workspaces only, and changes nothing", async () => {
    const { bea, ada, workspace } = await secondOrg();
    const { secret } = await issue(bea, 'read', 'Helpdesk');
    expect((await bearer('GET', `/api/w/${workspace}/settings`, secret)).statusCode).toBe(200);
    expect((await bearer('GET', '/api/workspaces', secret)).json().map((w: { id: string }) => w.id)).toEqual([workspace]);
    expect((await bearer('GET', '/api/w/default/settings', secret)).statusCode).toBe(404);
    expect((await bearer('GET', '/api/settings', secret)).statusCode).toBe(404);
    expect((await bearer('POST', `/api/w/${workspace}/analyze`, secret)).statusCode).toBe(401);
    expect((await bearer('GET', '/api/tokens', secret)).statusCode).toBe(401);
    // Its use is in its organization's audit; the first organization's sees nothing.
    expect((await app.workspaces.get(workspace)!.store.auditLog()).some((a) => a.via === 'org_token' && a.summary.includes('Helpdesk'))).toBe(true);
    expect((await app.workspaces.default.store.auditLog()).some((a) => a.via === 'org_token')).toBe(false);
    // Another organization's Admin does not see it nor revoke it.
    const own = (await get(bea, '/api/tokens')).json() as { id: string }[];
    expect((await get(ada, '/api/tokens')).json()).toEqual([]);
    expect((await send(ada, 'DELETE', `/api/tokens/${own[0]!.id}`)).statusCode).toBe(404);
    expect((await bearer('GET', `/api/w/${workspace}/settings`, secret)).statusCode).toBe(200);
  });

  it('OC-05: a revoked token, or an unknown one, is refused', async () => {
    const ada = await loginAs(ADA);
    const { token, secret } = await issue(ada, 'read');
    expect((await bearer('GET', '/api/w/default/settings', secret)).statusCode).toBe(200);
    await send(ada, 'DELETE', `/api/tokens/${token.id}`);
    expect((await bearer('GET', '/api/w/default/settings', secret)).statusCode).toBe(401);
    expect((await bearer('GET', '/api/w/default/settings', `dit_${'A'.repeat(43)}`)).statusCode).toBe(401);
  });

  it('OC-06: a criteria token reads no workspace through /api', async () => {
    const ada = await loginAs(ADA);
    const { secret } = await issue(ada, 'criteria');
    expect((await bearer('GET', '/api/w/default/settings', secret)).statusCode).toBe(401);
  });

  it("OC-07: erasing an organization's data removes its tokens", async () => {
    const { bea, ada, orgId } = await secondOrg();
    const { secret, token } = await issue(bea, 'read');
    expect((await send(ada, 'POST', `/api/orgs/${orgId}/erase`, { confirm: 'Beta' })).statusCode).toBeLessThan(300);
    expect(readFileSync(platform('api-tokens.json'), 'utf8')).not.toContain(token.id);
    expect((await bearer('GET', '/api/workspaces', secret)).statusCode).toBe(401);
  });
});

describe('criteria for DI Quality with an organization token', () => {
  it("CR-01: the token gives its organization's criteria, named by its suite alias", async () => {
    const ada = await loginAs(ADA);
    const key = await storyOf(ada, 'default');
    const { secret } = await issue(ada, 'criteria');
    const res = await bearer('GET', `/api/suite/criteria?organization=acme&key=${key}`, secret);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ organization: 'acme', workspace: 'default', key });
  });

  it("CR-02: another organization's token gives its own workspace and never the first organization's", async () => {
    const { ada, bea, workspace } = await secondOrg();
    const { secret } = await issue(bea, 'criteria');
    const key = await storyOf(bea, workspace);
    const res = await bearer('GET', `/api/suite/criteria?organization=beta&workspace=${workspace}&key=${key}`, secret);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ organization: 'beta', workspace, key });
    // Naming another organization is a 403; the first organization's workspace is not there.
    expect((await bearer('GET', `/api/suite/criteria?organization=acme&key=${await storyOf(ada, 'default')}`, secret)).statusCode).toBe(403);
    expect((await bearer('GET', `/api/suite/criteria?organization=beta&workspace=default&key=${key}`, secret)).statusCode).toBe(404);
  });

  it('CR-03: a read token, a revoked token or an unknown one gets no criteria', async () => {
    const ada = await loginAs(ADA);
    const key = await storyOf(ada, 'default');
    const read = await issue(ada, 'read');
    expect((await bearer('GET', `/api/suite/criteria?organization=acme&key=${key}`, read.secret)).statusCode).toBe(403);
    const criteria = await issue(ada, 'criteria');
    await send(ada, 'DELETE', `/api/tokens/${criteria.token.id}`);
    expect((await bearer('GET', `/api/suite/criteria?organization=acme&key=${key}`, criteria.secret)).statusCode).toBe(401);
    expect((await bearer('GET', `/api/suite/criteria?organization=acme&key=${key}`, `dit_${'B'.repeat(43)}`)).statusCode).toBe(401);
  });
});

describe("a story for tf login's person in their organization (AN12 step 5)", () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
  /** A person's token of `tf login` naming `organizations`, signed by the fake identity service below. */
  const tfLogin = (organizations: string[]) => {
    const now = Math.floor(Date.now() / 1000);
    const input = `${b64({ alg: 'RS256', typ: 'JWT', kid: 'k1' })}.${b64({ iss: suite.issuer, aud: ['di-definition', 'di-identity'], azp: 'di-agent-factory-cli', typ: 'Bearer', sub: 'sub-bea', name: 'Bea Beta', iat: now, exp: now + 300, organization: organizations })}`;
    return `${input}.${sign('sha256', Buffer.from(input), privateKey).toString('base64url')}`;
  };
  /** The suite's discovery and keys answered here; everything else by the fake Atlassian. */
  const withSuiteKeys = () => {
    const atlassian = globalThis.fetch;
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === `${suite.issuer}/.well-known/openid-configuration`) return json({ issuer: suite.issuer, jwks_uri: `${suite.issuer}/certs` });
      if (url === `${suite.issuer}/certs`) return json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig' }] });
      return atlassian(input, init);
    });
  };

  it("ST-M1: a person of beta reads beta's story and never the first organization's", async () => {
    const { ada, bea, workspace } = await secondOrg();
    withSuiteKeys();
    const key = await storyOf(bea, workspace);
    const res = await bearer('GET', `/api/suite/stories/${key}?workspace=${workspace}`, tfLogin(['beta']));
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ organization: 'beta', workspace, key, findings: [] });
    // The first organization's workspace is not beta's; acme is not in the token.
    expect((await bearer('GET', `/api/suite/stories/${key}?organization=beta&workspace=default`, tfLogin(['beta']))).statusCode).toBe(404);
    const acmeKey = await storyOf(ada, 'default');
    expect((await bearer('GET', `/api/suite/stories/${acmeKey}?organization=acme`, tfLogin(['beta']))).statusCode).toBe(403);
    expect((await bearer('GET', `/api/suite/stories/${acmeKey}?organization=acme`, tfLogin(['acme', 'beta']))).json()).toMatchObject({ organization: 'acme', workspace: 'default', key: acmeKey });
  });
});

describe('a chat question names its organization', () => {
  it('CH-01: without organization the question goes to the first organization, as before', async () => {
    const ada = await loginAs(ADA);
    const key = await storyOf(ada, 'default');
    expect((await ask(question(key))).statusCode).toBe(200);
    expect(await questionsIn(ada, 'default', key)).toHaveLength(1);
  });

  it("CH-02: with organization it reaches that organization's workspace, and never another's", async () => {
    const { ada, bea, workspace } = await secondOrg();
    const key = await storyOf(bea, workspace);
    const res = await ask(question(key, { organization: 'beta', workspace }));
    expect(res.statusCode, res.body).toBe(200);
    expect(await questionsIn(bea, workspace, key)).toHaveLength(1);
    // Another organization's workspace, named without the organization or with another one, is a 404 and nothing is written.
    expect((await ask(question(key, { workspace }))).statusCode).toBe(404);
    expect((await ask(question(key, { organization: 'acme', workspace }))).statusCode).toBe(404);
    const first = await storyOf(ada, 'default');
    expect((await ask(question(first, { organization: 'beta', workspace: 'default' }))).statusCode).toBe(404);
    expect((await ask(question(key, { organization: 'gamma' }))).statusCode).toBe(404);
    expect(await questionsIn(bea, workspace, key)).toHaveLength(1);
    expect(await questionsIn(ada, 'default', first)).toHaveLength(0);
  });

  it('CH-03: without accounts a question naming an organization is a 404, never filed in this installation\'s workspace', async () => {
    const other = tempDir();
    const single = await buildApp({ dataDir: other, authMode: 'token', channels: { secret: CHANNELS } });
    try {
      const signed = (body: object) => {
        const raw = JSON.stringify(body);
        const ts = String(Math.floor(Date.now() / 1000));
        return single.app.inject({ method: 'POST', url: '/api/webhooks/channels', headers: { 'content-type': 'application/json', 'x-di-timestamp': ts, 'x-di-signature': pdiSignature(CHANNELS, ts, raw) }, payload: raw });
      };
      const findings = async (key: string) =>
        ((await single.app.inject({ method: 'GET', url: `/api/items/${key}` })).json().item.findings as { origin: string }[]).filter((f) => f.origin === 'human');
      const key = (await single.app.inject({ method: 'GET', url: '/api/analysis' })).json().items.find((i: { type: string }) => i.type === 'story').key as string;
      const named = await signed(question(key, { organization: 'beta' }));
      expect(named.statusCode).toBe(404);
      expect(named.json().detail).toBe('No organization beta');
      expect((await signed(question(key, { organization: 'beta', workspace: 'default' }))).statusCode).toBe(404);
      expect(await findings(key)).toHaveLength(0);
      // Without organization nothing changes: the question lands in the default workspace.
      expect((await signed(question(key))).statusCode).toBe(200);
      expect(await findings(key)).toHaveLength(1);
    } finally {
      await single.app.close();
      removeDir(other);
    }
  });
});

describe('the shared secrets belong to the first organization', () => {
  it("WH-01: CI_WEBHOOK_SECRET is refused for another organization's workspace; its own secret works", async () => {
    const { workspace } = await secondOrg();
    const hook = (ws: string, secret: string) => app.app.inject({ method: 'POST', url: `/api/w/${ws}/webhooks/jira`, headers: { 'x-ci-webhook-secret': secret } });
    expect((await hook('default', WEBHOOK)).statusCode).toBe(202);
    expect((await hook(workspace, WEBHOOK)).statusCode).toBe(401);
    const { workspaceWebhookSecret } = await import('../src/routes-workspace.js');
    expect((await hook(workspace, workspaceWebhookSecret(WEBHOOK, workspace))).statusCode).toBe(202);
  });

  it("AT-01: the admin token reads no other organization's workspace, and the operator's routes still work", async () => {
    const { workspace, orgId } = await secondOrg();
    expect((await bearer('GET', `/api/w/${workspace}/settings`, 'dummy-admin-token')).statusCode).toBe(404);
    expect((await bearer('POST', `/api/w/${workspace}/analyze`, 'dummy-admin-token')).statusCode).toBe(404);
    expect((await bearer('GET', '/api/workspaces', 'dummy-admin-token')).json().map((w: { id: string }) => w.id)).toEqual(['default']);
    expect((await bearer('GET', '/api/w/default/settings', 'dummy-admin-token')).statusCode).toBe(200);
    expect((await app.workspaces.get(workspace)!.store.auditLog()).filter((a) => a.kind === 'access')).toEqual([]);
    const orgs = (await bearer('GET', '/api/orgs', 'dummy-admin-token')).json() as { id: string }[];
    expect(orgs.map((o) => o.id)).toContain(orgId);
  });
});
