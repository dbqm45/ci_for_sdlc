import { createHmac } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Identity as AccountIdentity } from '../src/accounts.js';
import type { SuiteLoginConfig } from '../src/suite-login.js';
import { ADA, browser, fakeAtlassian, login, removeDir, startAccounts, tempDir, type App, type Identity } from './accounts-helpers.js';

/**
 * pdi events of each organization (docs/plan-wielodostepnosc.md, step 9; pdi contract 0.44.0): an organization of the
 * suite other than the first sends its own events with the signed `organization` field and receives gate.decided for
 * its own changes only; the first organization works as before, without the field. pdi and Atlassian are fakes.
 */
const BEA: Identity = { account_id: 'acc-bea', name: 'Bea Beta', email: 'bea@beta.example' };
const as = (p: Identity): AccountIdentity => ({ provider: 'atlassian', subject: p.account_id, name: p.name, email: p.email! });
const SECRET = 'dummy-pdi-signing-secret';
const suite: SuiteLoginConfig = { issuer: 'http://localhost:8180/realms/suite', clientId: 'di-definition', clientSecret: 'dummy-suite-secret', organization: 'acme' };
const now = new Date('2026-12-24T10:00:00Z');

interface Sent {
  url: string;
  body: Record<string, unknown>;
}
let sent: Sent[] = [];
const pdiFetch = (async (url: string | URL, init?: { body?: string }) => {
  sent.push({ url: String(url), body: JSON.parse(String(init?.body ?? '{}')) });
  return new Response('{}', { status: 202 });
}) as typeof fetch;

let dir: string;
let app: App;
let fake: ReturnType<typeof fakeAtlassian>;
const saved = process.env.CI_DISABLE_SCHEDULE;
const start = () =>
  startAccounts(dir, {
    bootstrapEmail: ADA.email,
    operatorEmails: [ADA.email!],
    suite,
    aiPlatform: false,
    pdi: { eventsUrl: 'https://pdi.example.com', secret: SECRET, fetch: pdiFetch, clock: () => now },
  });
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
  return { ada: await loginAs(ADA), bea: await loginAs(BEA), workspace: opened.workspace.id };
}
const base = (ws: string) => (ws === 'default' ? '/api' : `/api/w/${ws}`);
/** Analyses `ws`, labels PAY-123 with `change:CHG-1` and analyses again. */
/** Analyses the workspace, puts `change` on a story (PAY-123, which is ready, or the first one that is not) and analyses again. */
const labelled = async (session: string, ws: string, change = 'CHG-1', notReady = false) => {
  const w = app.workspaces.get(ws)!;
  await send(session, 'POST', `${base(ws)}/analyze`);
  const key = notReady ? w.engine.state.result!.items.find((i) => i.type === 'story' && i.readiness === 'not_ready')!.key : 'PAY-123';
  const project = (await w.store.demoContext()) ?? w.engine.state.context!;
  project.requirements.find((r) => r.key === key)!.labels.push(`change:${change}`);
  await w.store.saveDemoContext(project);
  expect((await send(session, 'POST', `${base(ws)}/analyze`)).statusCode).toBe(200);
};

const sign = (body: string) => {
  const ts = String(Math.floor(now.getTime() / 1000));
  return { 'content-type': 'application/json', 'x-pdi-timestamp': ts, 'x-pdi-event': 'gate.decided', 'x-pdi-signature': `v1=${createHmac('sha256', SECRET).update(`${ts}.${body}`).digest('hex')}` };
};
const decided = (p: { id?: string; organization?: string } = {}) =>
  JSON.stringify({
    id: p.id ?? 'gate.decided-evt-1',
    type: 'gate.decided',
    occurred_at: '2026-12-24T10:00:00Z',
    source: 'pdi',
    contract_version: p.organization === undefined ? '0.4.0' : '0.44.0',
    ...(p.organization !== undefined && { organization: p.organization }),
    payload: { change: 'CHG-1', gate: 'approve-for-implementation', outcome: 'approved', decision: 'DEC-41' },
  });
const webhook = (body: string) => app.app.inject({ method: 'POST', url: '/api/webhooks/pdi', payload: body, headers: sign(body) });
const approvalIn = async (session: string, ws: string) => (await get(session, `${base(ws)}/items/PAY-123`)).json().approval as { decision?: string } | undefined;
const auditIn = async (session: string, ws: string) => ((await get(session, `${base(ws)}/audit`)).json() as { kind: string; summary: string }[]).filter((a) => a.kind === 'pdi');
const ofOrg = (organization?: string) => sent.filter((s) => s.body.organization === organization).map((s) => s.body);

beforeEach(async () => {
  dir = tempDir();
  process.env.CI_DISABLE_SCHEDULE = 'true';
  fake = fakeAtlassian();
  sent = [];
  app = await start();
});
afterEach(async () => {
  await app.app.close();
  vi.unstubAllGlobals();
  removeDir(dir);
  if (saved === undefined) delete process.env.CI_DISABLE_SCHEDULE;
  else process.env.CI_DISABLE_SCHEDULE = saved;
});

describe('one organization works as before', () => {
  it('OE-01: its events carry no organization and a gate.decided without one approves in its workspace', async () => {
    const ada = await loginAs(ADA);
    await labelled(ada, 'default');
    await app.deliverPdi();
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.every((s) => !('organization' in s.body) && s.body.contract_version !== '0.44.0')).toBe(true);
    expect(sent.some((s) => s.body.type === 'readiness.changed' && (s.body.payload as { change: string }).change === 'CHG-1')).toBe(true);
    const res = await webhook(decided());
    expect(res.statusCode).toBe(200);
    expect(res.json().approved).toEqual(['PAY-123']);
    expect(await approvalIn(ada, 'default')).toMatchObject({ decision: 'DEC-41' });
  });

  it("OE-02: the first organization's own suite alias is the first organization", async () => {
    const ada = await loginAs(ADA);
    await labelled(ada, 'default');
    const res = await webhook(decided({ organization: 'acme' }));
    expect(res.statusCode).toBe(200);
    expect(res.json().approved).toEqual(['PAY-123']);
  });
});

describe('another organization of the suite has its own pdi link', () => {
  it('OE-03: its readiness and decisions go out with its alias and contract 0.44.0; the first one sends hers without', async () => {
    const { ada, bea, workspace } = await secondOrg('beta');
    await labelled(ada, 'default');
    await labelled(bea, workspace);
    await app.deliverPdi();
    const beta = ofOrg('beta');
    expect(beta.some((e) => e.type === 'readiness.changed' && (e.payload as { change: string }).change === 'CHG-1')).toBe(true);
    expect(beta.every((e) => e.contract_version === '0.44.0')).toBe(true);
    const first = ofOrg(undefined);
    expect(first.some((e) => e.type === 'readiness.changed' && (e.payload as { change: string }).change === 'CHG-1')).toBe(true);
    expect(first.every((e) => !('organization' in e))).toBe(true);
    expect(sent.length).toBe(beta.length + first.length);
  });

  it("OE-04: its people see its own link and changes; a request for approval goes out with its alias", async () => {
    const { ada, bea, workspace } = await secondOrg('beta');
    await labelled(ada, 'default');
    await labelled(bea, workspace, 'CHG-2', true);
    const changes = (await get(bea, '/api/changes')).json() as { pdi: boolean; changes: { change: string; readiness: string }[] };
    expect(changes.pdi).toBe(true);
    expect(changes.changes.map((c) => [c.change, c.readiness])).toEqual([['CHG-2', 'not_ready']]);
    const asked = await send(bea, 'POST', '/api/changes/CHG-2/request-approval', { note: 'please' });
    expect(asked.statusCode).toBe(200);
    expect(asked.json().event).toMatchObject({ type: 'gate.requested', organization: 'beta', contract_version: '0.44.0' });
    const mine = (await get(bea, '/api/pdi')).json() as { requested: Record<string, unknown> };
    expect(Object.keys(mine.requested)).toEqual(['CHG-2']);
    const theirs = (await get(ada, '/api/pdi')).json() as { requested: Record<string, unknown>; outbox: { event: { organization?: string } }[] };
    expect(theirs.requested).toEqual({});
    expect(theirs.outbox.some((e) => e.event.organization)).toBe(false);
    await app.deliverPdi();
    expect(ofOrg('beta').filter((e) => e.type === 'gate.requested')).toHaveLength(1);
    expect(ofOrg(undefined).some((e) => e.type === 'gate.requested')).toBe(false);
  });

  it('OE-05: a gate.decided with its alias approves its stories only, audited in its workspace', async () => {
    const { ada, bea, workspace } = await secondOrg('beta');
    await labelled(ada, 'default');
    await labelled(bea, workspace);
    const res = await webhook(decided({ organization: 'beta' }));
    expect(res.statusCode).toBe(200);
    expect(res.json().approved).toEqual(['PAY-123']);
    expect(await approvalIn(bea, workspace)).toMatchObject({ decision: 'DEC-41' });
    expect(await approvalIn(ada, 'default')).toBeUndefined();
    expect((await auditIn(bea, workspace)).some((a) => a.summary.includes('DEC-41'))).toBe(true);
    expect((await auditIn(ada, 'default')).some((a) => a.summary.includes('DEC-41'))).toBe(false);
  });

  it('OE-06: the same event id in two organizations is two events; each one once', async () => {
    const { ada, bea, workspace } = await secondOrg('beta');
    await labelled(ada, 'default');
    await labelled(bea, workspace);
    expect((await webhook(decided())).json().approved).toEqual(['PAY-123']);
    expect((await webhook(decided({ organization: 'beta' }))).json().approved).toEqual(['PAY-123']);
    expect((await webhook(decided({ organization: 'beta' }))).json()).toMatchObject({ duplicate: true });
    expect((await webhook(decided())).json()).toMatchObject({ duplicate: true });
  });

  it('OE-07: an unknown, invalid or unlinked organization gets the same 403, with nothing stored or approved', async () => {
    const { ada, bea, workspace } = await secondOrg('beta');
    await labelled(ada, 'default');
    await labelled(bea, workspace);
    const before = [await auditIn(ada, 'default'), await auditIn(bea, workspace)];
    const replies = [];
    for (const organization of ['globex', 'Not An Alias', '']) {
      const res = await webhook(decided({ organization }));
      expect(res.statusCode, organization).toBe(403);
      replies.push(res.json().detail);
      expect(JSON.stringify(res.json())).not.toMatch(/acme|beta/);
    }
    expect(new Set(replies).size).toBe(1);
    expect([await auditIn(ada, 'default'), await auditIn(bea, workspace)]).toEqual(before);
    expect(await approvalIn(ada, 'default')).toBeUndefined();
    expect(await approvalIn(bea, workspace)).toBeUndefined();
    // Not remembered either: the same id with the right organization is handled.
    expect((await webhook(decided({ organization: 'beta' }))).json().approved).toEqual(['PAY-123']);
  });
});

describe('another organization without a suite alias has no pdi link', () => {
  it('OE-08: it does not see pdi, nothing of it is sent, and pdi cannot reach it', async () => {
    const { ada, bea, workspace } = await secondOrg();
    await labelled(ada, 'default');
    await labelled(bea, workspace);
    for (const url of ['/api/changes', '/api/pdi', '/api/suite-decisions']) expect((await get(bea, url)).statusCode, url).toBe(404);
    expect((await send(bea, 'POST', '/api/changes/CHG-1/request-approval', {})).statusCode).toBe(404);
    await app.deliverPdi();
    expect(sent.every((s) => !('organization' in s.body))).toBe(true);
    expect(sent.filter((s) => s.body.type === 'readiness.changed')).toHaveLength(1);
    const orgs = readDoc('orgs.json');
    expect((await webhook(decided({ organization: String(orgs[1]?.id).slice(0, 8) }))).statusCode).toBe(403);
    expect(await approvalIn(bea, workspace)).toBeUndefined();
  });
});
