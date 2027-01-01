import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Identity as AccountIdentity } from '../src/accounts.js';
import { run } from '../src/erase-org-cli.js';
import { ADA, browser, fakeAtlassian, login, removeDir, startAccounts, tempDir, type App, type Identity } from './accounts-helpers.js';

/**
 * The suite operator's removal of an organization (dbqm45/pdi docs/plan-usuwanie-organizacji.md, step 5): the command
 * finds the organization by its suite alias and erases it through the running service, as the operator's page does.
 */
const BEA: Identity = { account_id: 'acc-bea', name: 'Bea Beta', email: 'bea@globex.example' };
const TOKEN = 'dummy-admin-token';
const as = (p: Identity): AccountIdentity => ({ provider: 'atlassian', subject: p.account_id, name: p.name, email: p.email! });
const saved = process.env.CI_DISABLE_SCHEDULE;
let dir: string;
let app: App;
let fake: ReturnType<typeof fakeAtlassian>;
const start = () => startAccounts(dir, { bootstrapEmail: ADA.email, operatorEmails: [ADA.email!], adminToken: TOKEN });
const platform = (name: string) => join(dir, 'workspaces', '_platform', name);

/** fetch against the app in this process, as the command reaches the service on 127.0.0.1 in its container. */
const calls: string[] = [];
const viaApp = (async (url: string | URL, init?: RequestInit) => {
  const u = new URL(String(url));
  calls.push(`${init?.method ?? 'GET'} ${u.pathname}`);
  const res = await app.app.inject({
    method: (init?.method ?? 'GET') as 'GET' | 'POST',
    url: u.pathname + u.search,
    headers: { ...(init?.headers as Record<string, string>), host: u.host },
    ...(init?.body !== undefined && { payload: String(init.body) }),
  });
  return new Response(res.body, { status: res.statusCode, headers: { 'content-type': 'application/json' } });
}) as typeof fetch;

const env = { CI_SUITE_ORGANIZATION: 'acme', CI_ADMIN_TOKEN: TOKEN, PORT: '4317' };
async function erase(args: string[], e: Record<string, string> = env) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(args, { env: e, fetch: viaApp, out: (l) => out.push(l), err: (l) => err.push(l) });
  return { code, out: out.map((l) => JSON.parse(l) as Record<string, unknown>), err: err.join('\n') };
}

beforeEach(async () => {
  dir = tempDir();
  calls.length = 0;
  process.env.CI_DISABLE_SCHEDULE = 'true';
  fake = fakeAtlassian();
  app = await start();
  // The suite organization "globex": its workspace, its Owner and one open invitation.
  const ada = (await login(app.app)).session!;
  const opened = (await app.app.inject({ method: 'POST', url: '/api/orgs', headers: browser(ada), payload: { name: 'Globex', workspace: { id: 'shop' }, ownerEmail: BEA.email } })).json() as { org: { id: string } };
  await app.accounts.admit(as(BEA), 'owner', opened.org.id);
  await app.app.close();
  const orgs = JSON.parse(readFileSync(platform('orgs.json'), 'utf8')) as { id: string }[];
  writeFileSync(platform('orgs.json'), JSON.stringify(orgs.map((o) => (o.id === opened.org.id ? { ...o, suite: 'globex' } : o))));
  app = await start();
  fake.state.as = ADA;
});
afterEach(async () => {
  await app.app.close();
  removeDir(dir);
  if (saved === undefined) delete process.env.CI_DISABLE_SCHEDULE;
  else process.env.CI_DISABLE_SCHEDULE = saved;
});

const orgNames = async () => ((await app.app.inject({ method: 'GET', url: '/api/orgs', headers: { authorization: `Bearer ${TOKEN}`, host: '127.0.0.1:4317' } })).json() as { name: string }[]).map((o) => o.name);

describe('erase-org-cli', () => {
  it('EOC-01: --dry-run counts and changes nothing; --confirm erases; a second run finds nothing', async () => {
    const dry = await erase(['globex', '--dry-run']);
    expect(dry.code).toBe(0);
    expect(dry.out).toEqual([{ organization: 'globex', dryRun: true, workspaces: 1, people: 1, invitations: 1, usageEvents: 0, surveyAnswers: 0, betaEnrollments: 0 }]);
    expect(await orgNames()).toContain('Globex');
    expect((await app.app.inject({ method: 'GET', url: '/api/erasures', headers: { authorization: `Bearer ${TOKEN}`, host: '127.0.0.1:4317' } })).json()).toEqual([]);

    const done = await erase(['globex', '--confirm', 'globex']);
    expect(done.code).toBe(0);
    expect(done.out).toEqual([{ organization: 'globex', dryRun: false, workspaces: 1, people: 1, invitations: 1, usageEvents: 0, surveyAnswers: 0, betaEnrollments: 0 }]);
    expect(await orgNames()).not.toContain('Globex');
    expect(readFileSync(platform('users.json'), 'utf8')).not.toContain(BEA.email!);

    const again = await erase(['globex', '--confirm', 'globex']);
    expect(again.code).toBe(0);
    expect(again.out[0]).toMatchObject({ workspaces: 0, people: 0, invitations: 0 });
    expect(again.err).toContain('nothing of globex was left');
  });

  it('EOC-02: refuses the default organization, a wrong confirmation, a bad alias and missing settings without a request', async () => {
    for (const [args, e, says] of [
      [['acme', '--confirm', 'acme'], env, 'default organization'],
      [['globex', '--confirm', 'acme'], env, '--confirm must repeat the alias'],
      [['globex'], env, 'usage'],
      [['Globex!', '--dry-run'], env, 'lowercase'],
      [['globex', '--dry-run'], { CI_ADMIN_TOKEN: TOKEN }, 'CI_SUITE_ORGANIZATION is not set'],
      [['globex', '--dry-run'], { CI_SUITE_ORGANIZATION: 'acme' }, 'CI_ADMIN_TOKEN is not set'],
    ] as [string[], Record<string, string>, string][]) {
      const r = await erase(args, e);
      expect(r.code, args.join(' ')).toBe(2);
      expect(r.err).toContain(says);
    }
    expect(calls).toEqual([]);
    expect(await orgNames()).toContain('Globex');
  });

  it('EOC-03: a refusal of the service is a failure, not a count', async () => {
    await expect(run(['globex', '--dry-run'], { env: { ...env, CI_ADMIN_TOKEN: 'not-the-token' }, fetch: viaApp, out: () => {}, err: () => {} })).rejects.toThrow('the service answered 401');
  });
});
