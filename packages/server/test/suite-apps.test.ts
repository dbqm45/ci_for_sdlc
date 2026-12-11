import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import { SUITE_APPS_CACHE_MS, SUITE_APPS_FAILURE_MS, SuiteApps, parseApplications } from '../src/suite-apps.js';

// The suite's app switcher (di-contract 0.38.0): the applications list from the identity service, against a fake one
// (discovery, a client_credentials token endpoint, GET /api/suite/applications). The answers are checked against the
// pinned copy of the contract's schema (fixtures/di-contract/0.38.0, scripts/pdi-contract.json).

const contract = (name: string) => JSON.parse(readFileSync(fileURLToPath(new URL(`./fixtures/di-contract/0.38.0/${name}`, import.meta.url)), 'utf8'));
const schema = new Ajv2020({ allErrors: true, strict: false }).compile(contract('applications.schema.json'));
const EXAMPLE = contract('applications.json');

const ISSUER = 'https://id.example.com/realms/suite';
const CFG = { issuer: ISSUER, clientId: 'di-definition', clientSecret: 'dummy-suite-secret' };
const SUB = 'f1d2c3b4-0000-4000-8000-0000000000b1';
const list = (organization = 'ck-global', applications = EXAMPLE.applications) => ({ organization, generated_at: '2026-12-11T10:00:00Z', applications });

function fakeIdentity() {
  const state = {
    tokens: 0,
    lists: [] as { query: Record<string, string>; authorization: string }[],
    forms: [] as URLSearchParams[],
    metaIssuer: ISSUER,
    answer: (_u: URL): { status: number; body: unknown } => ({ status: 200, body: list() }),
  };
  const reply = (body: unknown, status = 200) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const http = (async (input: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(input));
    if (u.pathname === '/realms/suite/.well-known/openid-configuration') return reply({ issuer: state.metaIssuer, token_endpoint: `${ISSUER}/protocol/openid-connect/token` });
    if (u.pathname === '/realms/suite/protocol/openid-connect/token') {
      state.tokens += 1;
      state.forms.push(new URLSearchParams(String(init?.body)));
      return reply({ access_token: `token-${state.tokens}`, expires_in: 300 });
    }
    if (u.pathname === '/api/suite/applications') {
      state.lists.push({ query: Object.fromEntries(u.searchParams), authorization: (init?.headers as Record<string, string>).authorization! });
      const { status, body } = state.answer(u);
      return reply(body, status);
    }
    return reply({ error: 'not found' }, 404);
  }) as typeof fetch;
  return { state, http };
}

const clock = () => {
  let t = Date.parse('2026-12-11T10:00:00Z');
  return { now: () => t, advance: (ms: number) => (t += ms) };
};

describe('the suite applications list (src/suite-apps.ts)', () => {
  it('SA-01: the parser takes what the contract takes: the example, and a null url', () => {
    expect(schema(EXAMPLE)).toBe(true);
    expect(parseApplications(EXAMPLE)).toEqual({ organization: 'ck-global', applications: EXAMPLE.applications });
    const broken = [
      { ...EXAMPLE, extra: 1 },
      list('ck-global', [{ ...EXAMPLE.applications[0], email: 'x@example.com' }]),
      list('ck-global', [{ ...EXAMPLE.applications[0], url: 7 }]),
      list('ck-global', [{ ...EXAMPLE.applications[0], url: 'http://evil.example.com' }]),
      list('ck-global', [{ ...EXAMPLE.applications[0], url: 'https://user@evil.example.com' }]),
      list('ck-global', [{ ...EXAMPLE.applications[0], app: 'Bad App' }]),
      list('ck-global', [{ ...EXAMPLE.applications[0], name: '' }]),
      list('ck-global', [{ ...EXAMPLE.applications[0], access: 'yes' }]),
      list('Not An Alias!'),
      { ...list(), generated_at: '2026-12-11' },
      list('ck-global', Array.from({ length: 31 }, () => EXAMPLE.applications[0])),
    ];
    for (const b of broken) {
      expect(schema(b), JSON.stringify(b).slice(0, 120)).toBe(false);
      expect(() => parseApplications(b)).toThrow(/contract|at most 30/);
    }
  });

  it("SA-02: a client_credentials token, then the issuer origin's /api/suite/applications for that organization and person", async () => {
    const fake = fakeIdentity();
    const apps = new SuiteApps(CFG, { fetch: fake.http });
    expect(apps.applicationsUrl).toBe('https://id.example.com/api/suite/applications');
    expect(await apps.forPerson('ck-global', SUB)).toEqual({ organization: 'ck-global', applications: EXAMPLE.applications });
    expect(fake.state.lists).toEqual([{ query: { organization: 'ck-global', sub: SUB }, authorization: 'Bearer token-1' }]);
    const form = fake.state.forms[0]!;
    expect([form.get('grant_type'), form.get('client_id'), form.get('client_secret')]).toEqual(['client_credentials', 'di-definition', 'dummy-suite-secret']);
  });

  it('SA-03: the list is kept five minutes, the token until shortly before it expires', async () => {
    const fake = fakeIdentity();
    const c = clock();
    const apps = new SuiteApps(CFG, { fetch: fake.http, now: c.now });
    await apps.forPerson('ck-global', SUB);
    await apps.forPerson('ck-global', SUB);
    expect(fake.state.lists).toHaveLength(1);
    c.advance(SUITE_APPS_CACHE_MS + 1);
    await apps.forPerson('ck-global', SUB);
    expect(fake.state.lists).toHaveLength(2);
    expect(fake.state.tokens).toBe(2);
  });

  it('SA-04: nothing for a bad person or alias, a non-member, or an answer outside the contract; failures logged without secrets', async () => {
    const logs: string[] = [];
    const fake = fakeIdentity();
    const apps = new SuiteApps(CFG, { fetch: fake.http, log: (r) => logs.push(r) });
    expect(await apps.forPerson('ck-global', 'ada')).toBeNull();
    expect(await apps.forPerson('Not An Alias!', SUB)).toBeNull();
    expect(fake.state.lists).toHaveLength(0);
    fake.state.answer = () => ({ status: 404, body: { error: 'not found' } });
    expect(await apps.forPerson('ck-global', SUB)).toBeNull();
    expect(logs).toEqual([]);
    const cases: [string, { status: number; body: unknown }, RegExp][] = [
      ['acme', { status: 200, body: list('acme', [{ ...EXAMPLE.applications[0], email: 'x@example.com' }]) }, /other fields than the contract/],
      ['globex', { status: 200, body: list('acme') }, /another organization/],
      ['umbrella', { status: 500, body: {} }, /HTTP 500/],
      ['hooli', { status: 200, body: 'not json' }, /other than JSON/],
    ];
    for (const [org, answer, why] of cases) {
      fake.state.answer = () => answer;
      expect(await apps.forPerson(org, SUB)).toBeNull();
      expect(logs.at(-1)).toMatch(why);
    }
    const all = logs.join('\n');
    for (const secret of ['token-', 'dummy-suite-secret', 'x@example.com', SUB]) expect(all).not.toContain(secret);
  });

  it('SA-05: a failure is remembered a minute; a refused token is replaced once; another issuer gets no secret', async () => {
    const c = clock();
    const fake = fakeIdentity();
    const apps = new SuiteApps(CFG, { fetch: fake.http, now: c.now });
    fake.state.answer = () => ({ status: 503, body: {} });
    expect(await apps.forPerson('ck-global', SUB)).toBeNull();
    fake.state.answer = () => ({ status: 200, body: list() });
    expect(await apps.forPerson('ck-global', SUB)).toBeNull();
    c.advance(SUITE_APPS_FAILURE_MS + 1);
    expect(await apps.forPerson('ck-global', SUB)).not.toBeNull();

    let first = true;
    fake.state.answer = () => (first ? ((first = false), { status: 401, body: {} }) : { status: 200, body: list('acme') });
    const before = fake.state.tokens;
    expect((await apps.forPerson('acme', SUB))?.organization).toBe('acme');
    expect(fake.state.tokens).toBe(before + 1);

    const down = new SuiteApps(CFG, { fetch: (async () => { throw new TypeError('fetch failed'); }) as typeof fetch });
    expect(await down.forPerson('ck-global', SUB)).toBeNull();
    const other = fakeIdentity();
    other.state.metaIssuer = 'https://evil.example.com/realms/suite';
    expect(await new SuiteApps(CFG, { fetch: other.http }).forPerson('ck-global', SUB)).toBeNull();
    expect(other.state.tokens).toBe(0);
    expect(() => new SuiteApps({ ...CFG, issuer: 'http://id.example.com/realms/suite' })).toThrow(/https/);
  });
});
