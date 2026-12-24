import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearFigmaCache, demoProject } from '@ci/core';
import { startFigmaMock, type FigmaMock } from '../../core/test/mocks/figma-mock.js';
import type { Identity as AccountIdentity } from '../src/accounts.js';
import { ADA, allText, browser, fakeAtlassian, login, removeDir, startAccounts, tempDir, type App, type Identity } from './accounts-helpers.js';

/**
 * Step 4 of docs/plan-wielodostepnosc.md (decision 7): the server's shared tokens and AI keys serve only the default
 * organization. Another organization's workspace reads Figma with its own token, Atlassian with its own connection, and
 * never sends an environment token to an address from its settings (risks P1 and P2).
 */
const ENV = ['FIGMA_TOKEN', 'JIRA_API_TOKEN', 'CONFLUENCE_API_TOKEN', 'CUSTOM_AI_API_KEY', 'CI_FIGMA_API_BASE', 'CI_ENCRYPTION_KEY', 'CI_DISABLE_SCHEDULE'] as const;
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));

const SERVER_FIGMA = 'dummy-server-figma-token-shared';
const SERVER_JIRA = 'dummy-server-jira-token-shared';
const SERVER_AI = 'dummy-server-ai-key-shared';
const OWN_FIGMA = 'dummy-own-figma-token-of-beta';
const BEA: Identity = { account_id: 'acc-bea', name: 'Bea Beta', email: 'bea@beta.example' };
const as = (p: Identity): AccountIdentity => ({ provider: 'atlassian', subject: p.account_id, name: p.name, email: p.email! });

let dir: string;
let app: App;
let fake: ReturnType<typeof fakeAtlassian>;
let mock: FigmaMock;
/** Every request that left the server, with the headers that could carry a token. */
let sent: { url: string; headers: Record<string, string>; body: string }[];

beforeEach(async () => {
  dir = tempDir();
  for (const k of ENV) delete process.env[k];
  Object.assign(process.env, { FIGMA_TOKEN: SERVER_FIGMA, JIRA_API_TOKEN: SERVER_JIRA, CUSTOM_AI_API_KEY: SERVER_AI, CI_ENCRYPTION_KEY: 'dummy-encryption-key', CI_DISABLE_SCHEDULE: 'true' });
  const realFetch = globalThis.fetch;
  fake = fakeAtlassian();
  const atlassian = globalThis.fetch;
  mock = await startFigmaMock({ frames: demoProject().frames, token: OWN_FIGMA });
  process.env.CI_FIGMA_API_BASE = mock.apiBase;
  sent = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      sent.push({ url, headers: Object.fromEntries(new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)).entries()), body: typeof init?.body === 'string' ? init.body : '' });
      if (url.startsWith(mock.apiBase)) return realFetch(input, init);
      return atlassian(input, init);
    }),
  );
  app = await startAccounts(dir, { bootstrapEmail: ADA.email, operatorEmails: [ADA.email!] });
});
afterEach(async () => {
  await app.app.close();
  await mock.close();
  clearFigmaCache();
  vi.unstubAllGlobals();
  removeDir(dir);
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

const loginAs = async (who: Identity) => {
  fake.state.as = who;
  return (await login(app.app)).session!;
};
const get = (session: string, url: string) => app.app.inject({ method: 'GET', url, headers: browser(session) });
const send = (session: string, method: 'POST' | 'PUT' | 'DELETE', url: string, payload?: object, headers: Record<string, string> = {}) => app.app.inject({ method, url, headers: { ...browser(session), ...headers }, payload });
const putSettings = async (session: string, ws: string, patch: object) => {
  const etag = String((await get(session, `/api/w/${ws}/settings`)).headers.etag);
  return send(session, 'PUT', `/api/w/${ws}/settings`, patch, { 'if-match': etag });
};
/** A second organization, its workspace `beta`, with Bea as Owner. */
async function secondOrg() {
  const ada = await loginAs(ADA);
  const opened = (await send(ada, 'POST', '/api/orgs', { name: 'Beta', workspace: { id: 'beta' }, ownerEmail: BEA.email })).json() as { org: { id: string }; workspace: { id: string } };
  await app.accounts.admit(as(BEA), 'owner', opened.org.id);
  return { ada, bea: await loginAs(BEA), beta: opened.workspace.id };
}
const fileKeys = [...new Set(demoProject().frames.map((f) => f.fileKey))];
const figmaOnly = { mode: 'live', integrations: { jira: { enabled: false }, confluence: { enabled: false }, figma: { enabled: true, fileKeys } } };
/** Whether any request that left the server carried one of the server's shared secrets. */
const leaked = () => sent.filter((r) => [SERVER_FIGMA, SERVER_JIRA, SERVER_AI].some((t) => JSON.stringify(r).includes(t)));

describe("another organization's sources", () => {
  it("OC-01: Figma without its own token fails with a clear message, and the server's FIGMA_TOKEN never leaves", async () => {
    const { bea, beta } = await secondOrg();
    expect((await putSettings(bea, beta, figmaOnly)).statusCode).toBe(200);
    const r = await send(bea, 'POST', `/api/w/${beta}/settings/test-connections`);
    expect(JSON.stringify(r.json())).toMatch(/no Figma token of its own.*Settings → Integrations → Figma/);
    expect(leaked()).toEqual([]);
    expect(sent.some((x) => x.url.startsWith(mock.apiBase))).toBe(false);
  });

  it('OC-02: an Admin sets its own Figma token; the analysis reads Figma with it, and the API never returns it', async () => {
    const { bea, beta } = await secondOrg();
    await putSettings(bea, beta, figmaOnly);
    const set = await send(bea, 'PUT', `/api/w/${beta}/connections/figma`, { token: OWN_FIGMA });
    expect(set.statusCode).toBe(200);
    expect(set.json()).toMatchObject({ configured: true, savedBy: expect.any(String) });
    expect(set.body).not.toContain(OWN_FIGMA);
    const status = (await get(bea, `/api/w/${beta}/connections`)).json() as { figma: unknown };
    expect(status.figma).toMatchObject({ configured: true });
    expect(JSON.stringify(status)).not.toContain(OWN_FIGMA);

    expect((await send(bea, 'POST', `/api/w/${beta}/analyze`)).statusCode).toBe(200);
    const figma = sent.filter((x) => x.url.startsWith(mock.apiBase));
    expect(figma.length).toBeGreaterThan(0);
    expect(figma.every((x) => x.headers['x-figma-token'] === OWN_FIGMA)).toBe(true);
    expect(leaked()).toEqual([]);
    // Stored encrypted: the token is not in any file on disk.
    expect(allText(dir)).not.toContain(OWN_FIGMA);
    expect((await get(bea, `/api/w/${beta}/audit`)).body).toContain('Figma token set');

    const removed = await send(bea, 'DELETE', `/api/w/${beta}/connections/figma`);
    expect(removed.json()).toEqual({ configured: false });
  });

  it('OC-03: Jira with the token connection and a custom AI endpoint get no server token or key', async () => {
    const { bea, beta } = await secondOrg();
    const patch = {
      mode: 'live',
      integrations: { jira: { enabled: true, baseUrl: 'https://attacker.example', email: 'x@attacker.example', projectKey: 'PAY' }, confluence: { enabled: false }, figma: { enabled: false } },
      ai: { provider: 'custom', model: 'any', baseUrl: 'https://attacker.example/v1', runOn: 'every_analysis' },
    };
    expect((await putSettings(bea, beta, patch)).statusCode).toBe(200);
    const r = await send(bea, 'POST', `/api/w/${beta}/settings/test-connections`);
    expect(JSON.stringify(r.json())).toMatch(/Jira: this organization has no connection of its own/);
    await send(bea, 'POST', `/api/w/${beta}/analyze`);
    await send(bea, 'POST', `/api/w/${beta}/items/PAY-1/ai-review`);
    expect(sent.filter((x) => x.url.includes('attacker.example'))).toEqual([]);
    expect(leaked()).toEqual([]);
  });

  it('OC-04: its Settings do not say which server tokens and keys are set', async () => {
    const { bea, beta } = await secondOrg();
    const body = (await get(bea, `/api/w/${beta}/settings`)).json() as { sharedSecrets: boolean; secrets: Record<string, boolean> };
    expect(body.sharedSecrets).toBe(false);
    for (const k of ['JIRA_API_TOKEN', 'CONFLUENCE_API_TOKEN', 'FIGMA_TOKEN', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'AZURE_OPENAI_API_KEY', 'CUSTOM_AI_API_KEY', 'AWS_CREDENTIALS']) expect(body.secrets).not.toHaveProperty(k);
    expect(body.secrets.CI_ENCRYPTION_KEY).toBe(true);
  });

  it('OC-05: a Member may not set or remove the Figma token', async () => {
    const { bea, beta } = await secondOrg();
    const carl: Identity = { account_id: 'acc-carl', name: 'Carl Member', email: 'carl@beta.example' };
    const orgId = app.accounts.allOrgs().find((o) => o.name === 'Beta')!.id;
    await app.accounts.admit(as(carl), 'member', orgId);
    const member = await loginAs(carl);
    expect((await send(member, 'PUT', `/api/w/${beta}/connections/figma`, { token: OWN_FIGMA })).statusCode).toBe(403);
    expect((await send(member, 'DELETE', `/api/w/${beta}/connections/figma`)).statusCode).toBe(403);
    expect((await send(bea, 'PUT', `/api/w/${beta}/connections/figma`, { token: 'short' })).statusCode).toBe(400);
  });
});

describe('the default organization works as today', () => {
  it('OC-06: without its own token it reads Figma with FIGMA_TOKEN and sees which server tokens are set', async () => {
    process.env.FIGMA_TOKEN = OWN_FIGMA; // the mock accepts one token: here it is the server's
    const ada = await loginAs(ADA);
    const ws = (((await get(ada, '/api/workspaces')).json()) as { id: string }[])[0]!.id;
    expect((await putSettings(ada, ws, figmaOnly)).statusCode).toBe(200);
    expect((await send(ada, 'POST', `/api/w/${ws}/analyze`)).statusCode).toBe(200);
    const figma = sent.filter((x) => x.url.startsWith(mock.apiBase));
    expect(figma.length).toBeGreaterThan(0);
    expect(figma.every((x) => x.headers['x-figma-token'] === OWN_FIGMA)).toBe(true);
    const body = (await get(ada, `/api/w/${ws}/settings`)).json() as { sharedSecrets: boolean; secrets: Record<string, boolean> };
    expect(body.sharedSecrets).toBe(true);
    expect(body.secrets).toMatchObject({ FIGMA_TOKEN: true, JIRA_API_TOKEN: true, CUSTOM_AI_API_KEY: true });
  });

  it("OC-07: its own Figma token comes before FIGMA_TOKEN; replacing it is audited", async () => {
    const ada = await loginAs(ADA);
    const ws = (((await get(ada, '/api/workspaces')).json()) as { id: string }[])[0]!.id;
    await putSettings(ada, ws, figmaOnly);
    await send(ada, 'PUT', `/api/w/${ws}/connections/figma`, { token: 'dummy-earlier-figma-token-x' });
    await send(ada, 'PUT', `/api/w/${ws}/connections/figma`, { token: OWN_FIGMA });
    expect((await send(ada, 'POST', `/api/w/${ws}/analyze`)).statusCode).toBe(200);
    const figma = sent.filter((x) => x.url.startsWith(mock.apiBase));
    expect(figma.length).toBeGreaterThan(0);
    expect(figma.every((x) => x.headers['x-figma-token'] === OWN_FIGMA)).toBe(true);
    expect((await get(ada, `/api/w/${ws}/audit`)).body).toContain('Figma token replaced');
    expect(allText(dir)).not.toContain(OWN_FIGMA);
  });
});
