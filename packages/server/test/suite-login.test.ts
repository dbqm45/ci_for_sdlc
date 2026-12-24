import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SUITE_CALLBACK_PATH, SUITE_LOGIN_COOKIE, suiteClaims, type SuiteLoginConfig } from '../src/suite-login.js';
import type { SuiteApps } from '../src/suite-apps.js';
import { ADA, browser, cookieNamed, fakeAtlassian, login, loginError, removeDir, startAccounts, tempDir, type App } from './accounts-helpers.js';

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

  it('SL-04: a person in no organization or without a role in any is refused with a reason, without a session', async () => {
    const fake = fakeSuite();
    running = await startAccounts(dir, { suite });
    fake.state.claims = person(['admin'], []);
    const outside = await suiteLogin(running.app, fake);
    expect(outside.session).toBeUndefined();
    expect(loginError(outside.back.headers.location)).toMatch(/not a member of the organization/);
    // Another organization is no longer refused as such (step 7), but it waits until the default one is set up.
    fake.state.claims = person(['admin'], ['globex']);
    const early = await suiteLogin(running.app, fake);
    expect(early.session).toBeUndefined();
    expect(loginError(early.back.headers.location)).toMatch(/not set up yet/);
    fake.state.claims = person([], ['acme', 'globex']);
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

  const roleIn = (roles: string[]) => ({ resource_access: { 'di-definition': { roles } }, groups: [] });
  /** The person's organizations from `/api/auth/me`, as alias → role. */
  const orgsOf = async (session?: string) => Object.fromEntries(((await me(running!.app, session)).organizations as { alias: string; role: string }[]).map((o) => [o.alias, o.role]));

  it('SL-09: each organization of the token gives its own role, and the default one is where the person starts', async () => {
    const fake = fakeSuite();
    running = await startAccounts(dir, { suite });
    fake.state.claims = perOrg({ acme: { resource_access: { 'di-definition': { roles: ['admin'] }, 'di-release': { roles: ['viewer'] } }, groups: ['/admins'] } });
    expect((await me(running.app, (await suiteLogin(running.app, fake)).session)).user.role).toBe('owner');
    // Editor in acme and admin in globex: Member in acme, where the session starts, and the first Owner of globex.
    fake.state.claims = perOrg({ globex: roleIn(['admin']), acme: roleIn(['editor']) }, ['viewer'], 'f1d2c3b4-0000-4000-8000-000000000002');
    const { session } = await suiteLogin(running.app, fake);
    expect((await me(running.app, session)).user).toMatchObject({ role: 'member' });
    expect((await me(running.app, session)).org.id).toBe(running.accounts.homeOrgId);
    expect(await orgsOf(session)).toEqual({ acme: 'member', globex: 'owner' });
  });

  it('SL-09b: admin in acme and viewer in globex, with globex configured, is Viewer in globex and starts there', async () => {
    const fake = fakeSuite();
    running = await startAccounts(dir, { suite: { ...suite, organization: 'globex' } });
    fake.state.claims = person(['admin'], ['globex']);
    await suiteLogin(running.app, fake); // the first Owner
    fake.state.claims = perOrg({ acme: roleIn(['admin']), globex: roleIn(['viewer']) }, [], 'f1d2c3b4-0000-4000-8000-000000000005');
    const { session } = await suiteLogin(running.app, fake);
    expect((await me(running.app, session)).user.role).toBe('viewer');
    expect(await orgsOf(session)).toEqual({ globex: 'viewer', acme: 'owner' });
    expect(suiteClaims(fake.state.claims, { clientId: 'di-definition' }).roles).toEqual({ acme: ['admin'], globex: ['viewer'] });
  });

  it('SL-10: roles of the top level are never taken; an organization without a role gives no membership', async () => {
    const fake = fakeSuite();
    running = await startAccounts(dir, { suite });
    fake.state.claims = person(['admin']);
    await suiteLogin(running.app, fake); // the first Owner
    // Member of acme without roles there, admin in globex, a top-level viewer role: globex only, where the session starts.
    fake.state.claims = perOrg({ acme: { groups: [] }, globex: roleIn(['admin']) }, ['viewer'], 'f1d2c3b4-0000-4000-8000-000000000003');
    const elsewhere = await suiteLogin(running.app, fake);
    expect(await orgsOf(elsewhere.session)).toEqual({ globex: 'owner' });
    expect((await me(running.app, elsewhere.session)).org.id).not.toBe(running.accounts.homeOrgId);
    // A top-level admin only, member of acme without roles there: refused (no role).
    fake.state.claims = perOrg({ acme: { groups: [] } }, ['admin'], 'f1d2c3b4-0000-4000-8000-000000000006');
    const topOnly = await suiteLogin(running.app, fake);
    expect(topOnly.session).toBeUndefined();
    expect(loginError(topOnly.back.headers.location)).toMatch(/no role in DI Definition/);
  });

  it('SL-11: malformed organization entries and aliases grant nothing', () => {
    const cfg = { clientId: 'di-definition' };
    expect(suiteClaims({ organization: { acme: { resource_access: { 'di-definition': { roles: 'admin' } } } } }, cfg).roles).toEqual({ acme: ['admin'] });
    expect(suiteClaims({ organization: { acme: ['x'] }, resource_access: { 'di-definition': { roles: ['viewer'] } } }, cfg)).toEqual({ organizations: ['acme'], roles: { acme: [] } });
    expect(suiteClaims({ organization: ['acme'], resource_access: { 'di-definition': { roles: ['admin'] } } }, cfg)).toEqual({ organizations: ['acme'], roles: {} });
    expect(suiteClaims({ organization: { acme: { resource_access: { 'di-definition': { roles: [1, null] } } } } }, cfg)).toEqual({ organizations: ['acme'], roles: { acme: [] } });
    expect(suiteClaims({ organization: { acme: { resource_access: [] } }, resource_access: 'admin' }, cfg)).toEqual({ organizations: ['acme'], roles: { acme: [] } });
    expect(suiteClaims({ organization: 42 }, cfg)).toEqual({ organizations: [], roles: {} });
    expect(suiteClaims(JSON.parse('{"organization":{"__proto__":{"resource_access":{"di-definition":{"roles":["admin"]}}}}}'), cfg).roles).toEqual({});
    // An alias the application cannot use (spaces, capitals, a `~`, too long) is left out, with its roles.
    const odd = { 'Bad Alias': roleIn(['admin']), 'ac~me': roleIn(['admin']), [`a${'b'.repeat(63)}`]: roleIn(['admin']), globex: roleIn(['editor']) };
    expect(suiteClaims({ organization: odd }, cfg)).toEqual({ organizations: ['globex'], roles: { globex: ['editor'] } });
    expect(suiteClaims({ organization: ['acme', 'Bad Alias'] }, cfg).organizations).toEqual(['acme']);
  });

  describe('several organizations (decisions 1-4)', () => {
    const ADMIN = 'f1d2c3b4-0000-4000-8000-0000000000a1';
    const BOB = 'f1d2c3b4-0000-4000-8000-0000000000b1';
    /** An admin who sets up acme, beta and gamma: the Owner of each. */
    const setUp = async (fake: ReturnType<typeof fakeSuite>) => {
      fake.state.claims = perOrg({ acme: roleIn(['admin']), beta: roleIn(['admin']), gamma: roleIn(['admin']) }, [], ADMIN);
      return (await suiteLogin(running!.app, fake)).session!;
    };
    const orgIdOf = (alias: string) => running!.accounts.allOrgs().find((o) => o.suite === alias)?.id;
    const switchTo = (session: string | undefined, organization: unknown, headers: Record<string, string> = {}) =>
      running!.app.inject({ method: 'POST', url: '/api/session/organization', headers: { ...browser(session), ...headers }, payload: { organization } });

    it('SL-15: an admin sets up each new organization, as its Owner, with a first workspace in demo mode', async () => {
      const fake = fakeSuite();
      running = await startAccounts(dir, { suite });
      const session = await setUp(fake);
      expect(await orgsOf(session)).toEqual({ acme: 'owner', beta: 'owner', gamma: 'owner' });
      for (const alias of ['beta', 'gamma']) {
        const id = orgIdOf(alias)!;
        const w = running.workspaces.all().filter((x) => x.orgId === id);
        expect(w.map((x) => x.id), alias).toEqual([`demo~${alias}`]);
        expect((await w[0]!.store.settings()).mode, alias).toBe('demo');
      }
      // Logging in again creates nothing more.
      const count = running.accounts.allOrgs().length;
      await suiteLogin(running.app, fake);
      expect(running.accounts.allOrgs()).toHaveLength(count);
      expect(running.workspaces.all().filter((x) => x.id.startsWith('demo~'))).toHaveLength(2);
    });

    it('SL-16: three organizations, one without a role: a different role in each, no membership where there is none', async () => {
      const fake = fakeSuite();
      running = await startAccounts(dir, { suite });
      await setUp(fake);
      fake.state.claims = perOrg({ acme: roleIn(['viewer']), beta: roleIn(['editor']), gamma: { groups: [] } }, [], BOB);
      const { session } = await suiteLogin(running.app, fake);
      expect(await orgsOf(session)).toEqual({ acme: 'viewer', beta: 'member' });
      expect((await me(running.app, session)).user.role).toBe('viewer');
      const moved = await switchTo(session, orgIdOf('beta'));
      expect(moved.statusCode).toBe(200);
      expect(moved.json()).toMatchObject({ id: orgIdOf('beta'), alias: 'beta', role: 'member' });
      expect((await me(running.app, session)).user.role).toBe('member');
      expect((await me(running.app, session)).org.id).toBe(orgIdOf('beta'));
    });

    it('SL-17: the switch takes only an organization of the person: another one, an unknown one or a bad body is refused', async () => {
      const fake = fakeSuite();
      running = await startAccounts(dir, { suite });
      await setUp(fake);
      fake.state.claims = perOrg({ acme: roleIn(['viewer']), beta: roleIn(['editor']), gamma: { groups: [] } }, [], BOB);
      const { session } = await suiteLogin(running.app, fake);
      expect((await switchTo(session, orgIdOf('gamma'))).statusCode).toBe(403);
      expect((await switchTo(session, '00000000-0000-4000-8000-000000000000')).statusCode).toBe(403);
      expect((await switchTo(session, 42)).statusCode).toBe(422);
      expect((await switchTo(undefined, orgIdOf('beta'))).statusCode).toBe(401);
      const noOrigin = await running.app.inject({ method: 'POST', url: '/api/session/organization', headers: { cookie: session! }, payload: { organization: orgIdOf('beta') } });
      expect(noOrigin.statusCode).toBe(403);
      expect((await me(running.app, session)).org.id).toBe(running.accounts.homeOrgId);
    });

    it('SL-18: Owner in one organization is not Owner in another', async () => {
      const fake = fakeSuite();
      running = await startAccounts(dir, { suite });
      await setUp(fake);
      // A second admin of beta: Admin there, beta already has its Owner.
      fake.state.claims = perOrg({ beta: roleIn(['admin']) }, [], BOB);
      expect(await orgsOf((await suiteLogin(running.app, fake)).session)).toEqual({ beta: 'admin' });
      // The first admin keeps admin in acme and becomes viewer in beta: Owner of acme, Viewer of beta.
      fake.state.claims = perOrg({ acme: roleIn(['admin']), beta: roleIn(['viewer']), gamma: roleIn(['admin']) }, [], ADMIN);
      const { session } = await suiteLogin(running.app, fake);
      expect(await orgsOf(session)).toEqual({ acme: 'owner', beta: 'viewer', gamma: 'owner' });
      await switchTo(session, orgIdOf('beta'));
      const members = await running.app.inject({ method: 'GET', url: '/api/members', headers: browser(session) });
      expect(members.statusCode).toBe(403);
    });

    it('SL-19: outside the default organization the session starts in the first organization by alias', async () => {
      const fake = fakeSuite();
      running = await startAccounts(dir, { suite });
      await setUp(fake);
      fake.state.claims = perOrg({ gamma: roleIn(['viewer']), beta: roleIn(['viewer']) }, [], BOB);
      const { session } = await suiteLogin(running.app, fake);
      expect((await me(running.app, session)).org.id).toBe(orgIdOf('beta'));
      // Without the admin role a new organization is not set up: refused when it is the only one, skipped otherwise.
      fake.state.claims = perOrg({ delta: roleIn(['editor']) }, [], 'f1d2c3b4-0000-4000-8000-0000000000d1');
      expect(loginError((await suiteLogin(running.app, fake)).back.headers.location)).toMatch(/not set up yet/);
      fake.state.claims = perOrg({ delta: roleIn(['editor']), acme: roleIn(['editor']) }, [], 'f1d2c3b4-0000-4000-8000-0000000000d1');
      expect(await orgsOf((await suiteLogin(running.app, fake)).session)).toEqual({ acme: 'member' });
      expect(orgIdOf('delta')).toBeUndefined();
    });

    it('SL-20: an organization no longer in the token loses its membership and its sessions at the next login', async () => {
      const fake = fakeSuite();
      running = await startAccounts(dir, { suite });
      await setUp(fake);
      fake.state.claims = perOrg({ acme: roleIn(['viewer']), beta: roleIn(['editor']) }, [], BOB);
      const first = (await suiteLogin(running.app, fake)).session;
      await switchTo(first, orgIdOf('beta'));
      fake.state.claims = perOrg({ acme: roleIn(['viewer']) }, [], BOB);
      const second = (await suiteLogin(running.app, fake)).session;
      expect(await orgsOf(second)).toEqual({ acme: 'viewer' });
      expect((await me(running.app, first)).user).toBeNull();
      expect((await switchTo(second, orgIdOf('beta'))).statusCode).toBe(403);
    });

    it('SL-21: a change from a tab that shows another organization is refused (409); the header never chooses one', async () => {
      const fake = fakeSuite();
      running = await startAccounts(dir, { suite });
      const session = await setUp(fake);
      const home = running.accounts.homeOrgId!;
      const post = (org: string) => running!.app.inject({ method: 'POST', url: '/api/decisions', headers: { ...browser(session), 'x-ci-organization': org }, payload: {} });
      expect((await post(orgIdOf('beta')!)).statusCode).toBe(409);
      expect((await post(home)).statusCode).not.toBe(409);
      // Reads are not blocked, and the header does not move the session.
      const read = await running.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: session, 'x-ci-organization': orgIdOf('beta')! } });
      expect(read.json().org.id).toBe(home);
      // The switch itself is not blocked by the tab it comes from.
      expect((await switchTo(session, orgIdOf('beta'), { 'x-ci-organization': home })).statusCode).toBe(200);
      expect((await post(home)).statusCode).toBe(409);
    });

    it('SL-22: one organization works as before: no list to choose from, the same account and role', async () => {
      const fake = fakeSuite();
      running = await startAccounts(dir, { suite });
      fake.state.claims = person(['admin']);
      const { session } = await suiteLogin(running.app, fake);
      const body = await me(running.app, session);
      expect(body.user.role).toBe('owner');
      expect(body.organizations).toEqual([{ id: running.accounts.homeOrgId, name: body.org.name, alias: 'acme', role: 'owner' }]);
      expect(running.accounts.allOrgs()).toHaveLength(1);
      expect(running.workspaces.all().map((w) => w.id)).toEqual(['default']);
    });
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
