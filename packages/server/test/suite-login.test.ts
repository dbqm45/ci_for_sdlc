import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SUITE_CALLBACK_PATH, SUITE_LOGIN_COOKIE, suiteClaims, type SuiteLoginConfig } from '../src/suite-login.js';
import type { SuiteApps } from '../src/suite-apps.js';
import { ADA, cookieNamed, fakeAtlassian, login, loginError, removeDir, startAccounts, tempDir, type App } from './accounts-helpers.js';

// Login through the suite's identity service (docs/SUITE-LOGIN-PLAN.md) against a fake OpenID provider: discovery,
// JWKS and a token endpoint that checks PKCE and issues an RS256 ID token with the claims the test chooses. The claims
// have the shape the real realm gives the di-definition client (Keycloak 26.7.5, roles per organization): no email.

const ISSUER = 'http://localhost:8180/realms/suite';
const suite: SuiteLoginConfig = { issuer: ISSUER, clientId: 'di-definition', clientSecret: 'dummy-suite-secret', organization: 'acme' };

const b64 = (v: unknown) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');
const jwt = (key: KeyObject, claims: Record<string, unknown>, kid = 'k1') => {
  const input = `${b64({ alg: 'RS256', typ: 'JWT', kid })}.${b64(claims)}`;
  return `${input}.${sign('sha256', Buffer.from(input), key).toString('base64url')}`;
};

/** A person with `roles` in each of `organizations`: roles per organization, as the realm gives them (Keycloak 26.7.5). */
const person = (roles: string[], organizations: string[] = ['acme'], sub = 'f1d2c3b4-0000-4000-8000-000000000001') => ({
  sub,
  name: 'Ola Test',
  preferred_username: 'ola.test',
  organization: Object.fromEntries(organizations.map((o) => [o, { resource_access: { 'di-definition': { roles }, 'di-release': { roles: ['admin'] } }, groups: [] }])),
  resource_access: { account: { roles: ['view-profile'] } },
});

function fakeSuite() {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const stranger = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  const grants = new Map<string, { nonce: string; challenge: string }>();
  const state = {
    claims: person(['editor']) as Record<string, unknown>,
    /** Changes the issued token after the standard claims are set (a bad audience, an old token, another key). */
    tamper: (c: Record<string, unknown>) => c,
    key: privateKey,
    tokenForms: [] as URLSearchParams[],
  };
  const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === `${ISSUER}/.well-known/openid-configuration`)
        return reply({ issuer: ISSUER, authorization_endpoint: `${ISSUER}/protocol/openid-connect/auth`, token_endpoint: `${ISSUER}/protocol/openid-connect/token`, jwks_uri: `${ISSUER}/protocol/openid-connect/certs` });
      if (url === `${ISSUER}/protocol/openid-connect/certs`) return reply({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' }] });
      if (url === `${ISSUER}/protocol/openid-connect/token`) {
        const form = new URLSearchParams(String(init?.body ?? ''));
        state.tokenForms.push(form);
        const grant = grants.get(form.get('code') ?? '');
        const verifier = form.get('code_verifier') ?? '';
        if (!grant || createHash('sha256').update(verifier).digest('base64url') !== grant.challenge) return reply({ error: 'invalid_grant' }, 400);
        const now = Math.floor(Date.now() / 1000);
        const claims = state.tamper({ iss: ISSUER, aud: 'di-definition', azp: 'di-definition', typ: 'ID', iat: now, exp: now + 300, nonce: grant.nonce, ...state.claims });
        return reply({ access_token: 'dummy-access', token_type: 'Bearer', expires_in: 300, id_token: jwt(state.key, claims) });
      }
      return new Response('not found', { status: 404 });
    }),
  );
  /** Plays the person signing in at the identity service: the code for the authorization request in `location`. */
  const approve = (location: string) => {
    const auth = new URL(location);
    const code = `code-${grants.size}`;
    grants.set(code, { nonce: auth.searchParams.get('nonce')!, challenge: auth.searchParams.get('code_challenge')! });
    return { code, state: auth.searchParams.get('state')! };
  };
  return { state, approve, stranger };
}

/** The whole suite login through the API; `session` is the `ci_session=…` pair when one was set. */
async function suiteLogin(app: App['app'], fake: ReturnType<typeof fakeSuite>) {
  const start = await app.inject({ method: 'GET', url: '/api/auth/suite/login' });
  const cookie = cookieNamed(start.headers['set-cookie'], SUITE_LOGIN_COOKIE)?.split(';')[0] ?? '';
  const { code, state } = fake.approve(String(start.headers.location));
  const back = await app.inject({ method: 'GET', url: `${SUITE_CALLBACK_PATH}?code=${code}&state=${state}`, headers: { cookie } });
  const session = cookieNamed(back.headers['set-cookie'], 'ci_session')?.split(';')[0];
  return { start, back, session };
}

const me = async (app: App['app'], session?: string) => (await app.inject({ method: 'GET', url: '/api/auth/me', headers: session ? { cookie: session } : {} })).json();

let dir: string;
let running: App | undefined;
beforeEach(() => {
  dir = tempDir();
});
afterEach(async () => {
  await running?.app.close();
  running = undefined;
  vi.unstubAllGlobals();
  removeDir(dir);
});

describe('login through the suite identity service', () => {
  it('SL-01: without the suite settings the suite login is off and not offered', async () => {
    running = await startAccounts(dir);
    expect((await running.app.inject({ method: 'GET', url: '/api/auth/suite/login' })).statusCode).toBe(404);
    expect((await me(running.app)).suiteLogin).toBe(false);
  });

  it('SL-02: the login redirects to the issuer with PKCE (S256), state, nonce, organization:* and no email scope', async () => {
    const fake = fakeSuite();
    running = await startAccounts(dir, { suite });
    expect((await me(running.app)).suiteLogin).toBe(true);
    const start = await running.app.inject({ method: 'GET', url: '/api/auth/suite/login' });
    expect(start.statusCode).toBe(302);
    const url = new URL(String(start.headers.location));
    expect(`${url.origin}${url.pathname}`).toBe(`${ISSUER}/protocol/openid-connect/auth`);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: 'di-definition',
      response_type: 'code',
      scope: 'openid profile organization:*',
      redirect_uri: `http://localhost:4317${SUITE_CALLBACK_PATH}`,
      code_challenge_method: 'S256',
    });
    expect(url.searchParams.get('scope')).not.toMatch(/email|organization:(?!\*)/);
    for (const p of ['state', 'nonce', 'code_challenge']) expect(url.searchParams.get(p)).toMatch(/^[\w-]{20,}$/);
    const cookie = cookieNamed(start.headers['set-cookie'], SUITE_LOGIN_COOKIE)!;
    expect(cookie).toContain(`Path=${SUITE_CALLBACK_PATH}`);
    expect(cookie).toContain('HttpOnly');
    expect(fake.state.tokenForms).toHaveLength(0);
  });

  it('SL-03: a person with the editor role in the organization comes in as Member, as the same account next time', async () => {
    const fake = fakeSuite();
    running = await startAccounts(dir, { suite });
    fake.state.claims = person(['admin']);
    expect((await suiteLogin(running.app, fake)).session).toBeDefined(); // the first Owner (SL-06)
    fake.state.claims = person(['editor'], ['acme'], 'f1d2c3b4-0000-4000-8000-000000000002');
    const first = await suiteLogin(running.app, fake);
    expect(first.back.headers.location).toBe('/');
    expect((await me(running.app, first.session)).user).toMatchObject({ name: 'Ola Test', role: 'member' });
    const again = await suiteLogin(running.app, fake);
    expect((await me(running.app, again.session)).user.id).toBe((await me(running.app, first.session)).user.id);
    // The client secret goes to the token endpoint only, with the PKCE verifier.
    expect(fake.state.tokenForms.at(-1)?.get('client_secret')).toBe('dummy-suite-secret');
    expect(fake.state.tokenForms.at(-1)?.get('code_verifier')).toMatch(/^[\w-]{43,}$/);
  });

  it('SL-04: a person outside the organization or without a role is refused with a reason, without a session', async () => {
    const fake = fakeSuite();
    running = await startAccounts(dir, { suite });
    fake.state.claims = person(['admin'], ['globex']);
    const outside = await suiteLogin(running.app, fake);
    expect(outside.session).toBeUndefined();
    expect(loginError(outside.back.headers.location)).toMatch(/not a member of the organization/);
    fake.state.claims = person([]);
    const noRole = await suiteLogin(running.app, fake);
    expect(noRole.session).toBeUndefined();
    expect(loginError(noRole.back.headers.location)).toMatch(/no role in DI Definition/);
  });

  it('SL-05: a token signed with another key, for another client, with another nonce or expired is refused', async () => {
    const fake = fakeSuite();
    running = await startAccounts(dir, { suite });
    fake.state.claims = person(['admin']);
    const bad: [string, () => void][] = [
      ['key', () => (fake.state.key = fake.stranger)],
      ['aud', () => (fake.state.tamper = (c) => ({ ...c, aud: 'di-release' }))],
      ['azp', () => (fake.state.tamper = (c) => ({ ...c, azp: 'di-release' }))],
      ['nonce', () => (fake.state.tamper = (c) => ({ ...c, nonce: 'forged' }))],
      ['exp', () => (fake.state.tamper = (c) => ({ ...c, exp: Math.floor(Date.now() / 1000) - 600 }))],
      ['iss', () => (fake.state.tamper = (c) => ({ ...c, iss: 'http://localhost:8180/realms/other' }))],
    ];
    for (const [name, spoil] of bad) {
      const key = fake.state.key;
      spoil();
      const r = await suiteLogin(running.app, fake);
      expect(r.session, name).toBeUndefined();
      expect(loginError(r.back.headers.location), name).toMatch(/login failed|not accept/i);
      fake.state.key = key;
      fake.state.tamper = (c) => c;
    }
    // A callback without the login cookie, or with a state it did not start, is refused before any token request.
    const forms = fake.state.tokenForms.length;
    const noCookie = await running.app.inject({ method: 'GET', url: `${SUITE_CALLBACK_PATH}?code=x&state=y` });
    expect(loginError(noCookie.headers.location)).toMatch(/expired/);
    expect(fake.state.tokenForms).toHaveLength(forms);
  });

  it('SL-06: the first person with admin on an empty installation becomes Owner; Owner stays with admin, drops with viewer', async () => {
    const fake = fakeSuite();
    running = await startAccounts(dir, { suite });
    fake.state.claims = person(['editor']);
    expect(loginError((await suiteLogin(running.app, fake)).back.headers.location)).toMatch(/administrator/);
    fake.state.claims = person(['admin']);
    const owner = await suiteLogin(running.app, fake);
    expect((await me(running.app, owner.session)).user.role).toBe('owner');
    expect((await me(running.app, (await suiteLogin(running.app, fake)).session)).user.role).toBe('owner');
    fake.state.claims = person(['viewer']);
    expect((await me(running.app, (await suiteLogin(running.app, fake)).session)).user.role).toBe('viewer');
  });

  it('SL-07: a person from the suite is no operator and has no e-mail', async () => {
    const fake = fakeSuite();
    running = await startAccounts(dir, { suite, operatorEmails: ['ola.test'] });
    fake.state.claims = person(['admin']);
    const { session } = await suiteLogin(running.app, fake);
    expect((await me(running.app, session)).user).toMatchObject({ email: '', operator: false, role: 'owner' });
  });

  // Roles per organization (di-identity docs/plan-role-per-organizacja.md, step 6): the organization claim is an object
  // by alias, and this application's roles sit only under the organization's entry (Keycloak 26.7.5). The top-level
  // `resource_access` never gives roles.
  const perOrg = (organization: Record<string, unknown>, topLevelRoles: string[] = [], sub = 'f1d2c3b4-0000-4000-8000-000000000001') => ({
    ...person([], [], sub),
    organization,
    resource_access: { account: { roles: ['view-profile'] }, ...(topLevelRoles.length ? { 'di-definition': { roles: topLevelRoles } } : {}) },
  });

  it('SL-08: the organization claim as a list counts for membership but gives no roles, even with top-level roles', async () => {
    const fake = fakeSuite();
    running = await startAccounts(dir, { suite });
    fake.state.claims = perOrg({}, ['admin']);
    fake.state.claims.organization = ['globex', 'acme'];
    const refused = await suiteLogin(running.app, fake);
    expect(refused.session).toBeUndefined();
    expect(loginError(refused.back.headers.location)).toMatch(/no role in DI Definition/);
  });

  it('SL-09: the organization claim as an object takes the roles of the configured organization only', async () => {
    const fake = fakeSuite();
    running = await startAccounts(dir, { suite });
    fake.state.claims = perOrg({ acme: { resource_access: { 'di-definition': { roles: ['admin'] }, 'di-release': { roles: ['viewer'] } }, groups: ['/admins'] } });
    expect((await me(running.app, (await suiteLogin(running.app, fake)).session)).user.role).toBe('owner');
    // A person in two organizations, editor in acme and admin in globex: only acme's role counts.
    fake.state.claims = perOrg(
      { globex: { resource_access: { 'di-definition': { roles: ['admin'] } }, groups: [] }, acme: { resource_access: { 'di-definition': { roles: ['editor'] } }, groups: [] } },
      ['viewer'],
      'f1d2c3b4-0000-4000-8000-000000000002',
    );
    expect((await me(running.app, (await suiteLogin(running.app, fake)).session)).user).toMatchObject({ role: 'member' });
  });

  it('SL-09b: admin in acme and viewer in globex, with globex configured, is Viewer only', async () => {
    const fake = fakeSuite();
    running = await startAccounts(dir, { suite: { ...suite, organization: 'globex' } });
    fake.state.claims = person(['admin'], ['globex']);
    await suiteLogin(running.app, fake); // the first Owner
    fake.state.claims = perOrg(
      { acme: { resource_access: { 'di-definition': { roles: ['admin'] } }, groups: [] }, globex: { resource_access: { 'di-definition': { roles: ['viewer'] } }, groups: [] } },
      [],
      'f1d2c3b4-0000-4000-8000-000000000005',
    );
    expect((await me(running.app, (await suiteLogin(running.app, fake)).session)).user.role).toBe('viewer');
    expect(suiteClaims(fake.state.claims, { clientId: 'di-definition', organization: 'globex' }).roles).toEqual(['viewer']);
  });

  it('SL-10: roles of another organization or of the top level are never taken', async () => {
    const fake = fakeSuite();
    running = await startAccounts(dir, { suite });
    fake.state.claims = person(['admin']);
    await suiteLogin(running.app, fake); // the first Owner
    // Member of acme without roles there, admin only in globex, nothing at the top level: refused.
    fake.state.claims = perOrg({ acme: { groups: [] }, globex: { resource_access: { 'di-definition': { roles: ['admin'] } }, groups: [] } }, [], 'f1d2c3b4-0000-4000-8000-000000000003');
    const refused = await suiteLogin(running.app, fake);
    expect(refused.session).toBeUndefined();
    expect(loginError(refused.back.headers.location)).toMatch(/no role in DI Definition/);
    // The same with a top-level viewer role (the realm before the switch): still refused, no fallback.
    fake.state.claims = perOrg({ acme: { groups: [] }, globex: { resource_access: { 'di-definition': { roles: ['admin'] } }, groups: [] } }, ['viewer'], 'f1d2c3b4-0000-4000-8000-000000000003');
    expect(loginError((await suiteLogin(running.app, fake)).back.headers.location)).toMatch(/no role in DI Definition/);
    // A top-level admin only, member of acme without roles there: refused (no role).
    fake.state.claims = perOrg({ acme: { groups: [] } }, ['admin'], 'f1d2c3b4-0000-4000-8000-000000000006');
    const topOnly = await suiteLogin(running.app, fake);
    expect(topOnly.session).toBeUndefined();
    expect(loginError(topOnly.back.headers.location)).toMatch(/no role in DI Definition/);
    // Only in globex, even with roles there: not a member.
    fake.state.claims = perOrg({ globex: { resource_access: { 'di-definition': { roles: ['admin'] } }, groups: [] } }, ['admin'], 'f1d2c3b4-0000-4000-8000-000000000004');
    expect(loginError((await suiteLogin(running.app, fake)).back.headers.location)).toMatch(/not a member of the organization/);
  });

  it('SL-11: malformed organization entries grant nothing', () => {
    const cfg = { clientId: 'di-definition', organization: 'acme' };
    expect(suiteClaims({ organization: { acme: { resource_access: { 'di-definition': { roles: 'admin' } } } } }, cfg).roles).toEqual(['admin']);
    expect(suiteClaims({ organization: { acme: ['x'] }, resource_access: { 'di-definition': { roles: ['viewer'] } } }, cfg)).toEqual({ organizations: ['acme'], roles: [] });
    expect(suiteClaims({ organization: ['acme'], resource_access: { 'di-definition': { roles: ['admin'] } } }, cfg)).toEqual({ organizations: ['acme'], roles: [] });
    expect(suiteClaims({ organization: { acme: { resource_access: { 'di-definition': { roles: [1, null] } } } } }, cfg)).toEqual({ organizations: ['acme'], roles: [] });
    expect(suiteClaims({ organization: { acme: { resource_access: [] } }, resource_access: 'admin' }, cfg)).toEqual({ organizations: ['acme'], roles: [] });
    expect(suiteClaims({ organization: 42 }, cfg)).toEqual({ organizations: [], roles: [] });
    expect(suiteClaims(JSON.parse('{"organization":{"__proto__":{"resource_access":{"di-definition":{"roles":["admin"]}}}}}'), cfg).roles).toEqual([]);
  });

  it('SL-12: the app switcher lists the suite organization\'s applications for a suite person, nothing for anyone else', async () => {
    const fake = fakeSuite();
    const asked: [string, string][] = [];
    let answer: Awaited<ReturnType<SuiteApps['forPerson']>> = {
      organization: 'acme',
      applications: [
        { app: 'di-admin', name: 'Admin Console', url: 'https://id.example.com/admin', access: true },
        { app: 'di-definition', name: 'DI Definition', url: 'https://definition.example.com', access: true },
      ],
    };
    const suiteApps = { forPerson: async (o: string, s: string) => (asked.push([o, s]), answer) } as unknown as SuiteApps;
    running = await startAccounts(dir, { suite, suiteApps });
    expect((await running.app.inject({ method: 'GET', url: '/api/suite/apps' })).statusCode).toBe(401);
    fake.state.claims = person(['admin'], ['acme'], 'f1d2c3b4-0000-4000-8000-0000000000c1');
    const { session } = await suiteLogin(running.app, fake);
    const res = await running.app.inject({ method: 'GET', url: '/api/suite/apps', headers: { cookie: session! } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.json()).toEqual({ organization: 'acme', current: 'di-definition', apps: answer!.applications });
    expect(asked).toEqual([['acme', 'f1d2c3b4-0000-4000-8000-0000000000c1']]);
    answer = null;
    expect((await running.app.inject({ method: 'GET', url: '/api/suite/apps', headers: { cookie: session! } })).json()).toEqual({ apps: null });
  });

  it("SL-14: the app switcher asks for the applications of the session's organization, by its alias", async () => {
    const fake = fakeSuite();
    const asked: [string, string][] = [];
    const sub = 'f1d2c3b4-0000-4000-8000-0000000000c2';
    const suiteApps = { forPerson: async (o: string, s: string) => (asked.push([o, s]), { organization: o, applications: [] }) } as unknown as SuiteApps;
    running = await startAccounts(dir, { suite, suiteApps });
    fake.state.claims = person(['admin'], ['acme'], sub);
    const { session } = await suiteLogin(running.app, fake);
    const beta = await running.accounts.createOrg('Beta');
    await running.app.close();
    const doc = (name: string) => join(dir, 'workspaces', '_platform', name);
    const read = (name: string) => JSON.parse(readFileSync(doc(name), 'utf8')) as Record<string, unknown>[];
    writeFileSync(doc('orgs.json'), JSON.stringify(read('orgs.json').map((o) => (o.id === beta.id ? { ...o, suite: 'beta' } : o))));
    const memberships = read('memberships.json');
    writeFileSync(doc('memberships.json'), JSON.stringify([...memberships, { ...memberships[0], orgId: beta.id }]));
    writeFileSync(doc('sessions.json'), JSON.stringify(read('sessions.json').map((x) => ({ ...x, orgId: beta.id }))));
    running = await startAccounts(dir, { suite, suiteApps });
    const res = await running.app.inject({ method: 'GET', url: '/api/suite/apps', headers: { cookie: session! } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ organization: 'beta', current: 'di-definition' });
    expect(asked).toEqual([['beta', sub]]);
  });

  it('SL-13: a person who logged in with Atlassian gets no menu, and the identity service is not asked', async () => {
    fakeAtlassian();
    let asked = 0;
    const suiteApps = { forPerson: async () => (asked++, null) } as unknown as SuiteApps;
    running = await startAccounts(dir, { suite, suiteApps, bootstrapEmail: ADA.email });
    const { session } = await login(running.app);
    const res = await running.app.inject({ method: 'GET', url: '/api/suite/apps', headers: { cookie: session! } });
    expect(res.json()).toEqual({ apps: null });
    expect(asked).toBe(0);
  });
});
