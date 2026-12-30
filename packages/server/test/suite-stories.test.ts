import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp, type AppOptions } from '../src/app.js';
import type { StoredCommentFinding } from '../src/comment-findings.js';
import { DEFAULT_ATLASSIAN_SCOPES, type ConnectConfig } from '../src/connections.js';
import { TokenRefused } from '../src/suite-criteria.js';
import type { SuiteLoginConfig } from '../src/suite-login.js';
import { contractScenarios, storyOrganization, storyReader } from '../src/suite-stories.js';

// A story for the agent factory (AN12 step 5, pdi docs/plan-an12-ustalenia-z-komentarzy.md, decision 5): tf's intake
// reads it with the person's token of `tf login` (client di-agent-factory-cli), which carries the audience di-definition
// without its roles (DI Identity 0.1.63). Checked against a fake identity service; the claims have the shape
// di-identity's realm gives that client's token.

const ISSUER = 'http://localhost:8180/realms/suite';
const suite: SuiteLoginConfig = { issuer: ISSUER, clientId: 'di-definition', clientSecret: 'dummy-suite-secret', organization: 'acme' };
const connect: ConnectConfig = { mode: 'token', publicUrl: 'http://localhost:4317', atlassian: { clientId: '', clientSecret: '', scopes: DEFAULT_ATLASSIAN_SCOPES } };
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`../../core/test/fixtures/pdi-contract/0.46.0/${name}`, import.meta.url), 'utf8'));
const schema = fixture('story.schema.json');
const ajv = new Ajv2020({ allErrors: true, strict: false });
ajv.addSchema(schema, 'story');
const validScenario = ajv.compile({ $ref: 'story#/$defs/scenario' });
const validFinding = ajv.compile({ $ref: 'story#/$defs/finding' });

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
const jwt = (key: KeyObject, claims: Record<string, unknown>, header: Record<string, unknown> = { alg: 'RS256', typ: 'JWT', kid: 'k1' }) => {
  const input = `${b64(header)}.${b64(claims)}`;
  return `${input}.${sign('sha256', Buffer.from(input), key).toString('base64url')}`;
};
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const stranger = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;

/** A person's access token of `tf login`: no roles of di-definition, the organizations by alias. */
const person = (extra: Record<string, unknown> = {}) => {
  const now = Math.floor(Date.now() / 1000);
  return {
    iss: ISSUER,
    aud: ['di-decision', 'di-definition', 'di-identity'],
    azp: 'di-agent-factory-cli',
    typ: 'Bearer',
    iat: now,
    exp: now + 300,
    sub: '7c1e0000-0000-4000-8000-0000000000aa',
    name: 'Marek Wiśniewski',
    preferred_username: 'marek',
    organization: { acme: { resource_access: { 'di-decision': { roles: ['member'] } } } },
    ...extra,
  };
};
const service = (azp = 'di-quality') => ({ ...person(), azp, client_id: azp, preferred_username: `service-account-${azp}`, name: undefined });

let identityDown = false;
function fakeIdentity() {
  const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (identityDown) throw new TypeError('fetch failed');
      if (url === `${ISSUER}/.well-known/openid-configuration`) return reply({ issuer: ISSUER, jwks_uri: `${ISSUER}/protocol/openid-connect/certs` });
      if (url === `${ISSUER}/protocol/openid-connect/certs`) return reply({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' }] });
      return new Response('not found', { status: 404 });
    }),
  );
}

type App = Awaited<ReturnType<typeof buildApp>>;
let dir: string;
let running: App | undefined;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ci-suite-stories-'));
  vi.stubEnv('CI_DISABLE_SCHEDULE', 'true');
  identityDown = false;
  fakeIdentity();
});
afterEach(async () => {
  await running?.app.close();
  running = undefined;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

const start = async (opts: Partial<AppOptions> = {}) =>
  (running = await buildApp({ dataDir: dir, adminToken: 'dummy-admin-token', readToken: 'dummy-read-token', allowedHosts: ['ci.example.com'], allowedOrigins: [], connect, suite, ...opts }));
const URL_OK = '/api/suite/stories/PAY-123?organization=acme';
// tf runs on a person's computer or in CI: another Host, no read token.
const get = (app: App, url: string, token?: string, method: 'GET' | 'POST' = 'GET') =>
  app.app.inject({ method, url, headers: { host: 'di-definition.example.com', ...(token !== undefined && { authorization: `Bearer ${token}` }) } });

const source = (ref: string, quote: string) => ({ kind: 'comment' as const, ref, author: 'Anna Nowak', at: '2026-12-14', quote });
const stored: StoredCommentFinding[] = [
  { id: 'cf:1', kind: 'rejected', text: 'Cards are not scanned with the camera.', source: source('#2', 'we dropped scanning'), status: 'accepted', proposedAt: '2026-12-15T09:00:00.000Z', decidedBy: { name: 'Marek', id: 'sub-1' }, decidedAt: '2026-12-15T09:12:00.123Z' },
  { id: 'cf:2', kind: 'non_goal', text: 'No company cards in R1.', source: source('#5', 'company cards in R2'), status: 'proposed', proposedAt: '2026-12-15T09:00:00.000Z' },
  { id: 'cf:3', kind: 'decision', text: 'Use the vault for card data.', source: source('#6', 'the vault'), status: 'struck', proposedAt: '2026-12-15T09:00:00.000Z', decidedBy: { name: 'Ola' }, decidedAt: '2026-12-15T09:13:00.000Z' },
];
const seed = (app: App) => app.store.updateCommentFindings((all) => void (all['PAY-123'] = { readAt: '2026-12-15T08:59:00.456Z', findings: stored }));

describe('GET /api/suite/stories/:key', () => {
  it("ST-01: gives tf login's person the story's criteria and only the accepted findings, in the contract's shapes", async () => {
    const app = await start();
    await seed(app);
    const res = await get(app, URL_OK, jwt(privateKey, person()));
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const body = res.json();
    expect(body).toMatchObject({ organization: 'acme', workspace: 'default', key: 'PAY-123', type: 'story', title: 'Save payment method', url: 'http://localhost:4317/#/item/PAY-123' });
    expect(Object.keys(body).sort()).toEqual(['comments_read_at', 'findings', 'key', 'organization', 'scenarios', 'title', 'type', 'url', 'workspace']);
    expect(body.comments_read_at).toBe('2026-12-15T08:59:00Z');
    expect(body.scenarios.map((s: { id: string }) => s.id)).toEqual(Array.from({ length: 10 }, (_, i) => `AC-${i + 1}`));
    for (const s of body.scenarios) expect(validScenario(s), JSON.stringify(validScenario.errors)).toBe(true);
    // A proposal nobody decided and a struck one never leave; the quote and its comment number do.
    expect(body.findings).toEqual([
      { kind: 'rejected', text: 'Cards are not scanned with the camera.', source: source('#2', 'we dropped scanning'), accepted_by: { name: 'Marek', id: 'sub-1' }, accepted_at: '2026-12-15T09:12:00Z' },
    ]);
    for (const f of body.findings) expect(validFinding(f), JSON.stringify(validFinding.errors)).toBe(true);
    expect(res.body).not.toContain('company cards');
    expect(res.body).not.toContain('vault');
  });

  it('ST-02: without findings the list is empty, as before AN12', async () => {
    const app = await start();
    const body = (await get(app, URL_OK, jwt(privateKey, person()))).json();
    expect(body.findings).toEqual([]);
    expect(body).not.toHaveProperty('comments_read_at');
  });

  it("ST-03: the organization comes from the token: its only one when the query names none, else one it names", async () => {
    const app = await start();
    expect((await get(app, '/api/suite/stories/PAY-123', jwt(privateKey, person()))).json().organization).toBe('acme');
    // A person of two organizations names one; the token's list of aliases (no roles) counts too.
    const both = jwt(privateKey, person({ organization: ['acme', 'globex'] }));
    expect((await get(app, '/api/suite/stories/PAY-123', both)).statusCode).toBe(400);
    expect((await get(app, URL_OK, both)).statusCode).toBe(200);
    // An organization the token does not name: the same 403 whether it exists here or not.
    const other = jwt(privateKey, person({ organization: { globex: {} } }));
    expect((await get(app, URL_OK, other)).statusCode).toBe(403);
    expect((await get(app, '/api/suite/stories/PAY-123?organization=nowhere', other)).statusCode).toBe(403);
    // Named by the token, but not this installation's organization: no workspace there.
    expect((await get(app, '/api/suite/stories/PAY-123?organization=globex', both)).statusCode).toBe(404);
    expect((await get(app, '/api/suite/stories/PAY-123', jwt(privateKey, person({ organization: undefined })))).statusCode).toBe(400);
  });

  it.each([
    ['no token', undefined],
    ['not a JWT', 'dummy-token'],
    ['another key', jwt(stranger, person())],
    ['another issuer', jwt(privateKey, person({ iss: 'https://evil.example/realms/suite' }))],
    ['another audience', jwt(privateKey, person({ aud: ['di-identity'] }))],
    ['expired', jwt(privateKey, person({ exp: Math.floor(Date.now() / 1000) - 3600 }))],
    ['an ID token', jwt(privateKey, person({ typ: 'ID' }))],
    ['a token without a person', jwt(privateKey, person({ sub: undefined }))],
  ])('ST-04: refuses %s with a 401', async (_name, token) => {
    const app = await start();
    await seed(app);
    const res = await get(app, URL_OK, token);
    expect(res.statusCode).toBe(401);
    expect(res.headers['www-authenticate']).toBe('Bearer');
    expect(res.body).not.toContain('Save payment method');
  });

  it.each([
    ['a service account (DI Quality reads criteria elsewhere)', service()],
    ["an agent's token", person({ kind: 'agent', azp: 'agent-tf', owner: 'marek' })],
    ['a person signed in to another application', person({ azp: 'di-decision' })],
  ])('ST-05: refuses %s with a 403', async (_name, claims) => {
    const app = await start();
    const res = await get(app, URL_OK, jwt(privateKey, claims));
    expect(res.statusCode).toBe(403);
    expect(res.body).not.toContain('Save payment method');
  });

  it('ST-06: 404 for an unknown workspace or item, 400 for a bad parameter, the token checked first', async () => {
    const app = await start();
    const token = jwt(privateKey, person());
    expect((await get(app, `${URL_OK}&workspace=other`, token)).statusCode).toBe(404);
    expect((await get(app, '/api/suite/stories/PAY-999?organization=acme', token)).statusCode).toBe(404);
    expect((await get(app, `${URL_OK}&workspace=No_Such`, token)).statusCode).toBe(400);
    expect((await get(app, '/api/suite/stories/..%2Fx?organization=acme', token)).statusCode).toBe(400);
    expect((await get(app, '/api/suite/stories/PAY-123?organization=Acme!', token)).statusCode).toBe(400);
    expect((await get(app, '/api/suite/stories/PAY-999?organization=globex')).statusCode).toBe(401);
  });

  it('ST-07: does not exist without the suite; 503 when the identity service cannot be reached; other methods go to the guard', async () => {
    vi.stubEnv('CI_SUITE_ISSUER', '');
    vi.stubEnv('CI_SUITE_CLIENT_SECRET', '');
    vi.stubEnv('CI_SUITE_ORGANIZATION', '');
    const none = await start({ suite: undefined });
    expect((await get(none, URL_OK, jwt(privateKey, person()))).statusCode).toBe(404);
    await none.app.close();
    identityDown = true;
    const app = await start();
    const res = await get(app, URL_OK, jwt(privateKey, person()));
    expect(res.statusCode).toBe(503);
    expect(res.headers['retry-after']).toBe('60');
    expect((await get(app, URL_OK, jwt(privateKey, person()), 'POST')).statusCode).toBe(403);
  });
});

describe('story helpers', () => {
  it('ST-10: a reader is a person of an allowed client, with the organizations of the token', () => {
    expect(storyReader(person())).toEqual({ sub: person().sub, name: 'Marek Wiśniewski', organizations: ['acme'] });
    expect(storyReader(person({ organization: ['acme', 'Bad Alias'] })).organizations).toEqual(['acme']);
    expect(() => storyReader(service())).toThrow(TokenRefused);
    expect(() => storyReader(person({ azp: undefined }))).toThrow(TokenRefused);
    const reader = storyReader(person());
    expect(storyOrganization(reader, undefined)).toBe('acme');
    expect(() => storyOrganization(reader, 'globex')).toThrow(expect.objectContaining({ status: 403 }));
    expect(() => storyOrganization(reader, 42)).toThrow(expect.objectContaining({ status: 400 }));
  });

  it('ST-11: criteria become GWT, EARS or free scenarios, each valid against the contract', () => {
    const scenarios = contractScenarios({
      acceptanceCriteria: [],
      acScenarios: [
        { id: 'AC-1', format: 'gwt', given: ['a saved card'], when: 'the user pays', then: ['the card is charged'], text: 'Given a saved card…' },
        { id: 'AC-2', format: 'ears', when: 'the card expires', then: ['the system shall ask for a new one'], text: 'When the card expires…' },
        { id: 'AC-3', format: 'gwt', text: 'Given a card without When' },
        { id: 'AC-4', format: 'free', text: 'Works offline.' },
      ],
    });
    expect(scenarios.map((s) => s.format)).toEqual(['gwt', 'ears', 'free', 'free']);
    expect(scenarios[2]).toEqual({ id: 'AC-3', format: 'free', text: 'Given a card without When' });
    for (const s of scenarios) expect(validScenario(s), JSON.stringify(validScenario.errors)).toBe(true);
  });
});
