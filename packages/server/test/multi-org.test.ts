import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PdiEvent } from '@ci/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Identity as AccountIdentity } from '../src/accounts.js';
import type { SuiteLoginConfig } from '../src/suite-login.js';
import { ADA, browser, fakeAtlassian, login, removeDir, startAccounts, tempDir, type App, type Identity } from './accounts-helpers.js';

/**
 * People in several organizations and workspace ids per organization (docs/plan-wielodostepnosc.md, step 2): the model
 * behind one installation for every suite organization. Login still lets into the first organization only (step 7).
 */
const BEA: Identity = { account_id: 'acc-bea', name: 'Bea Beta', email: 'bea@beta.example' };
const EVE: Identity = { account_id: 'acc-eve', name: 'Eve Both', email: 'eve@example.com' };
const as = (p: Identity): AccountIdentity => ({ provider: 'atlassian', subject: p.account_id, name: p.name, email: p.email! });
const suite = (organization: string): SuiteLoginConfig => ({ issuer: 'http://localhost:8180/realms/suite', clientId: 'di-definition', clientSecret: 'dummy-suite-secret', organization });

let dir: string;
let app: App;
let fake: ReturnType<typeof fakeAtlassian>;
const saved = process.env.CI_DISABLE_SCHEDULE;

const start = (opts: Parameters<typeof startAccounts>[1] = {}) => startAccounts(dir, { bootstrapEmail: ADA.email, operatorEmails: [ADA.email!], ...opts });
const restart = async (opts: Parameters<typeof startAccounts>[1] = {}) => {
  await app.app.close();
  app = await start(opts);
};
const loginAs = async (who: Identity) => {
  fake.state.as = who;
  return (await login(app.app)).session!;
};
const get = (session: string, url: string) => app.app.inject({ method: 'GET', url, headers: browser(session) });
const send = (session: string, method: 'POST' | 'PATCH' | 'DELETE' | 'PUT', url: string, payload?: object) => app.app.inject({ method, url, headers: browser(session), payload });
const ids = async (session: string) => ((await get(session, '/api/workspaces')).json() as { id: string }[]).map((w) => w.id);
/** A second organization, its first workspace `beta`, with Bea as Owner. */
async function secondOrg() {
  const ada = await loginAs(ADA);
  const opened = (await send(ada, 'POST', '/api/orgs', { name: 'Beta', workspace: { id: 'beta' }, ownerEmail: BEA.email })).json() as { org: { id: string }; workspace: { id: string } };
  await app.accounts.admit(as(BEA), 'owner', opened.org.id);
  return { ada, bea: await loginAs(BEA), orgId: opened.org.id, workspace: opened.workspace.id };
}
const platform = (name: string) => join(dir, 'workspaces', '_platform', name);
const readDoc = (name: string) => JSON.parse(readFileSync(platform(name), 'utf8')) as Record<string, unknown>[];

beforeEach(async () => {
  dir = tempDir();
  process.env.CI_DISABLE_SCHEDULE = 'true';
  fake = fakeAtlassian();
  app = await start();
});
afterEach(async () => {
  await app.app.close();
  vi.unstubAllGlobals();
  removeDir(dir);
  if (saved === undefined) delete process.env.CI_DISABLE_SCHEDULE;
  else process.env.CI_DISABLE_SCHEDULE = saved;
});

describe('the default suite organization', () => {
  it('MO-01: the first organization gets the alias of CI_SUITE_ORGANIZATION, once; others get none', async () => {
    const { orgId } = await secondOrg();
    expect(app.accounts.allOrgs().map((o) => o.suite)).toEqual([undefined, undefined]);
    await restart({ suite: suite('acme') });
    expect(app.accounts.allOrgs()[0]!.suite).toBe('acme');
    expect(app.accounts.org(orgId)!.suite).toBeUndefined();
    await restart({ suite: suite('acme') });
    expect(readDoc('orgs.json').map((o) => o.suite)).toEqual(['acme', undefined]);
  });

  it('MO-02: another CI_SUITE_ORGANIZATION does not hand the data over: the server refuses to start', async () => {
    await loginAs(ADA);
    await restart({ suite: suite('acme') });
    await expect(start({ suite: suite('globex') })).rejects.toThrow(/CI_SUITE_ORGANIZATION.*globex.*acme/);
    expect(readDoc('orgs.json')[0]!.suite).toBe('acme');
  });

  it('MO-03: an installation set up after the alias is configured has it from the start', async () => {
    await restart({ suite: suite('acme') });
    await loginAs(ADA);
    expect(app.accounts.allOrgs()[0]!.suite).toBe('acme');
  });
});

describe('a person in several organizations', () => {
  it('MO-04: starts in the first organization and has the role of the current one', async () => {
    const { orgId, workspace } = await secondOrg();
    await app.accounts.admit(as(EVE), 'viewer');
    await app.accounts.admit(as(EVE), 'admin', orgId);
    const eve = await loginAs(EVE);
    expect((await get(eve, '/api/auth/me')).json()).toMatchObject({ user: { role: 'viewer' }, home: 'default' });
    expect(await ids(eve)).toEqual(['default']);
    expect((await get(eve, `/api/w/${workspace}/audit`)).statusCode).toBe(404);
    expect((await get(eve, '/api/members')).statusCode).toBe(403);
    expect(app.accounts.members().find((m) => m.name === EVE.name)?.role).toBe('viewer');
    expect(app.accounts.members(orgId).find((m) => m.name === EVE.name)?.role).toBe('admin');
  });

  it('MO-05: removed from one organization, the person stays in the other; the last one takes the account along', async () => {
    const { ada, bea, orgId } = await secondOrg();
    const id = await app.accounts.admit(as(EVE), 'viewer');
    await app.accounts.admit(as(EVE), 'member', orgId);
    const eve = await loginAs(EVE);
    expect((await send(bea, 'DELETE', `/api/members/${id}`)).statusCode).toBe(204);
    expect((await get(eve, '/api/workspaces')).statusCode, 'the session in the first organization goes on').toBe(200);
    expect(app.accounts.members().map((m) => m.name)).toContain(EVE.name);
    expect((await send(ada, 'DELETE', `/api/members/${id}`)).statusCode).toBe(204);
    expect((await get(eve, '/api/workspaces')).statusCode).toBe(401);
    expect(readDoc('users.json').map((u) => u.name)).not.toContain(EVE.name);
  });

  it('MO-06: removed from the current organization, the person is logged out and never moved to another by itself', async () => {
    const { ada, orgId } = await secondOrg();
    const id = await app.accounts.admit(as(EVE), 'viewer');
    await app.accounts.admit(as(EVE), 'member', orgId);
    const eve = await loginAs(EVE);
    await send(ada, 'DELETE', `/api/members/${id}`);
    expect((await get(eve, '/api/workspaces')).statusCode).toBe(401);
    expect(app.accounts.members(orgId).map((m) => m.name)).toContain(EVE.name);
  });

  it('MO-07: a suite login changes only the membership of the organization it lets into', async () => {
    const { orgId } = await secondOrg();
    await restart({ suite: suite('acme') });
    const person = { sub: 'f1d2c3b4-0000-4000-8000-000000000001', name: 'Ola Test', organizations: ['acme'], roles: { acme: ['editor'] } };
    await app.accounts.suiteLogin(person, 'acme');
    await app.accounts.admit({ provider: 'suite', subject: person.sub, name: person.name, email: '' }, 'admin', orgId);
    await app.accounts.suiteLogin({ ...person, roles: { acme: ['viewer'] } }, 'acme');
    expect(app.accounts.members().find((m) => m.name === person.name)?.role).toBe('viewer');
    expect(app.accounts.members(orgId).find((m) => m.name === person.name)?.role).toBe('admin');
  });

  it('MO-15: outside the first organization a login starts in the one joined first, also after a role change there', async () => {
    const { ada, orgId } = await secondOrg();
    const third = (await send(ada, 'POST', '/api/orgs', { name: 'Third', workspace: { id: 'third' }, ownerEmail: 'x@third.example' })).json() as { org: { id: string } };
    await app.accounts.admit(as(EVE), 'viewer', orgId);
    await app.accounts.admit(as(EVE), 'viewer', third.org.id);
    await app.accounts.admit(as(EVE), 'member', orgId);
    expect((await get(await loginAs(EVE), '/api/auth/me')).json()).toMatchObject({ user: { role: 'member' }, org: { id: orgId } });
  });

  it('MO-08: erasing an organization ends the sessions in it and keeps people who are also elsewhere', async () => {
    const { bea, orgId } = await secondOrg();
    await app.accounts.admit(as(EVE), 'viewer', orgId);
    const eve = await loginAs(EVE);
    await app.accounts.admit(as(EVE), 'viewer');
    await app.accounts.eraseOrg(orgId);
    expect((await get(bea, '/api/workspaces')).statusCode).toBe(401);
    expect((await get(eve, '/api/workspaces')).statusCode).toBe(401);
    expect(app.accounts.members().map((m) => m.name)).toContain(EVE.name);
  });

  it('MO-09: sessions from before organizations go on in the only organization of their person', async () => {
    const { ada, bea, workspace } = await secondOrg();
    await app.app.close();
    writeFileSync(platform('sessions.json'), JSON.stringify(readDoc('sessions.json').map(({ orgId: _, ...s }) => s)));
    app = await start();
    expect(await ids(ada)).toEqual(['default']);
    expect(await ids(bea)).toEqual([workspace]);
    expect(readDoc('sessions.json').every((s) => typeof s.orgId === 'string')).toBe(true);
  });
});

describe('workspace ids per organization', () => {
  it('MO-10: two organizations may use the same id; only the own one is reported as taken', async () => {
    const { ada, bea, workspace } = await secondOrg();
    expect(workspace).toMatch(/^beta~[a-z0-9]+$/);
    const suffix = workspace.slice('beta'.length);
    expect((await send(ada, 'POST', '/api/workspaces', { id: 'mobile' })).json()).toEqual({ id: 'mobile', name: 'mobile' });
    const other = await send(bea, 'POST', '/api/workspaces', { id: 'mobile', name: 'Mobile' });
    expect(other.statusCode).toBe(201);
    expect(other.json()).toEqual({ id: `mobile${suffix}`, name: 'Mobile' });
    for (const [who, url] of [[ada, '/api/workspaces'], [bea, '/api/workspaces']] as const) expect((await send(who, 'POST', url, { id: 'mobile' })).statusCode).toBe(409);
    expect(await ids(ada)).toEqual(['default', 'mobile']);
    expect(await ids(bea)).toEqual([workspace, `mobile${suffix}`]);
    expect((await get(ada, `/api/w/mobile${suffix}/settings`)).statusCode).toBe(404);
    expect((await get(bea, '/api/w/mobile/settings')).statusCode).toBe(404);
  });

  it('MO-11: an id from before the endings, taken by another organization, is not reported as taken', async () => {
    const { ada, orgId } = await secondOrg();
    await app.workspaces.create('legacy', 'Legacy', new Date().toISOString(), orgId);
    const r = await send(ada, 'POST', '/api/workspaces', { id: 'legacy' });
    expect(r.statusCode).toBe(201);
    expect(r.json().id).toMatch(/^legacy~/);
    expect((await get(ada, `/api/w/${r.json().id}/settings`)).statusCode).toBe(200);
  });

  it('MO-12: only the server adds the ending; every workspace route takes the full id, also after a restart', async () => {
    const { ada, bea, workspace } = await secondOrg();
    expect((await send(bea, 'POST', '/api/workspaces', { id: 'default' })).statusCode).toBe(409);
    for (const id of ['mobile~acme', 'mobile~', '~acme']) expect((await send(ada, 'POST', '/api/workspaces', { id })).statusCode, id).toBe(422);
    expect((await get(bea, `/api/w/${workspace}/settings`)).statusCode).toBe(200);
    expect((await get(bea, `/api/w/${encodeURIComponent(workspace)}/audit`)).statusCode).toBe(200);
    expect((await send(bea, 'PATCH', `/api/workspaces/${workspace}`, { name: 'Renamed' })).json()).toEqual({ id: workspace, name: 'Renamed' });
    await restart();
    expect((await get(bea, '/api/workspaces')).json()).toEqual([{ id: workspace, name: 'Renamed' }]);
    expect((await send(bea, 'DELETE', `/api/workspaces/${workspace}`, { confirm: workspace })).statusCode).toBe(200);
  });

  it('MO-13: an organization of the suite ends its ids with its alias', async () => {
    const { orgId } = await secondOrg();
    await app.app.close();
    writeFileSync(platform('orgs.json'), JSON.stringify(readDoc('orgs.json').map((o) => (o.id === orgId ? { ...o, suite: 'globex' } : o))));
    app = await start({ suite: suite('acme') });
    expect((await send(await loginAs(BEA), 'POST', '/api/workspaces', { id: 'mobile' })).json().id).toBe('mobile~globex');
  });
});

describe('decisions and the pdi link', () => {
  it("MO-14: another organization's decisions never go to the first organization's pdi", async () => {
    const sent: PdiEvent[] = [];
    const pdiFetch = (async (_url: string | URL, init?: { body?: string }) => {
      sent.push(JSON.parse(String(init?.body)) as PdiEvent);
      return new Response(JSON.stringify({ status: 'recorded', item: null, decision: 'DEC-1' }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    await restart({ pdi: { eventsUrl: 'https://pdi.example.com', secret: 'shared-with-pdi', fetch: pdiFetch } });
    const { ada, bea, workspace } = await secondOrg();
    const decide = async (session: string, base: string) => {
      const analysis = (await send(session, 'POST', `${base}/analyze`)).json();
      const item = analysis.items.find((i: { findings: { question?: unknown }[] }) => i.findings.some((f) => f.question));
      const finding = item.findings.find((f: { question?: unknown }) => f.question);
      const r = await send(session, 'POST', `${base}/decisions`, { questionId: finding.question.id, findingId: finding.id, itemKey: item.key, question: finding.question.text, answer: `Decided in ${base}`, effect: 'accept_risk', note: 'Reason' });
      expect(r.statusCode).toBe(200);
      await app.pdi.deliver();
    };
    await decide(bea, `/api/w/${workspace}`);
    expect(sent.filter((e) => e.type === 'decision.recorded')).toEqual([]);
    expect(JSON.stringify(await app.store.pdiOutbox())).not.toContain('Decided in');
    await decide(ada, '/api');
    expect(sent.filter((e) => e.type === 'decision.recorded')).toHaveLength(1);
  });

  it('MO-16: decisions another organization queued before the update are neither sent nor shown', async () => {
    const sent: PdiEvent[] = [];
    let up = false;
    const pdiFetch = (async (_url: string | URL, init?: { body?: string }) => {
      if (up) sent.push(JSON.parse(String(init?.body)) as PdiEvent);
      return new Response('{}', { status: up ? 200 : 503, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    await restart({ pdi: { eventsUrl: 'https://pdi.example.com', secret: 'shared-with-pdi', fetch: pdiFetch } });
    const { ada, workspace } = await secondOrg();
    await send(ada, 'POST', '/api/workspaces', { id: 'gone' });
    await send(ada, 'DELETE', '/api/workspaces/gone', { confirm: 'gone' });
    const queued = (id: string, ws?: string) => ({
      event: { id, type: 'decision.recorded', payload: { ref: id } } as unknown as PdiEvent,
      attempts: 0,
      nextAt: '2026-01-01T00:00:00.000Z',
      ...(ws && { workspace: ws }),
    });
    await app.store.updatePdiOutbox(() => [queued('evt-own'), queued('evt-gone', 'gone'), queued('evt-other', workspace)]);
    expect((await get(ada, '/api/pdi')).json().outbox.map((e: { event: PdiEvent }) => e.event.id)).toEqual(['evt-own', 'evt-gone']);
    up = true;
    await app.pdi.deliver();
    expect(sent.map((e) => e.id)).toEqual(['evt-own', 'evt-gone']);
    expect((await app.store.pdiOutbox()).map((e) => e.event.id), 'kept for the queue of its own organization (step 5)').toEqual(['evt-other']);
    await restart({ pdi: { eventsUrl: 'https://pdi.example.com', secret: 'shared-with-pdi', fetch: pdiFetch } });
    expect(await app.store.pdiOutbox(), 'moved out of the first organization at startup').toEqual([]);
    expect((await app.workspaces.get(workspace)!.store.pdiOutbox()).map((e) => e.event.id), "in its own organization's store").toEqual(['evt-other']);
    await app.pdi.deliver();
    expect(sent.map((e) => e.id), 'and still not sent').toEqual(['evt-own', 'evt-gone']);
  });
});
