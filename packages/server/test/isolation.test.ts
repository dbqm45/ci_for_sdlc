import { get as httpGet, type IncomingMessage } from 'node:http';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Identity as AccountIdentity } from '../src/accounts.js';
import { ADA, browser, fakeAtlassian, login, removeDir, routesOf, startAccounts, tempDir, type App, type Identity } from './accounts-helpers.js';
import { dropSchema, freshSchema, TEST_DATABASE_URL } from './pg-schema.js';

/**
 * Isolation of organizations (docs/plan-wielodostepnosc.md, step 3): `acme`, the first organization, and `globex` have
 * the same names and keys: a workspace asked for as `mobile`, the demo project, PAY-123 and the change CHG-1. What
 * globex wrote carries MARK, which is nowhere else. Nobody working in acme may list, read, change, search, get events
 * about or export any of it. Runs on files and, with CI_TEST_DATABASE_URL (CI), on Postgres.
 */
const MARK = 'zzglobexonly';
const OP: Identity = { ...ADA, name: 'Olga Operator' };
const ANN: Identity = { account_id: 'acc-ann', name: 'Ann Acme', email: 'ann@acme.example' };
const GUS: Identity = { account_id: 'acc-gus', name: `Gus ${MARK}`, email: `gus@${MARK}.example` };
const EVE: Identity = { account_id: 'acc-eve', name: 'Eve Both', email: 'eve@example.com' };
const as = (p: Identity): AccountIdentity => ({ provider: 'atlassian', subject: p.account_id, name: p.name, email: p.email! });

/**
 * How each route that is not a workspace's own is kept apart. A new route has to be added here, with its case:
 * - `none`: no organization's data;
 * - `organization`: the organization of the session (ISO-01, ISO-03);
 * - `first`: the first organization's pdi link; for another one it does not exist (ISO-02);
 * - `operator`: the installation's operator only (ISO-04);
 * - `signed`: a machine with a secret or a signature, no session (docs/plan-wielodostepnosc.md, steps 5, 6 and 9).
 */
const GLOBAL: Record<string, 'none' | 'organization' | 'first' | 'operator' | 'signed'> = {
  'GET /api/health': 'none',
  'GET /api/rules': 'none',
  'GET /api/openapi.json': 'none',
  'GET /api/auth/login': 'none',
  'GET /api/auth/suite/login': 'none',
  'GET /api/auth/suite/callback': 'none',
  'GET /api/connections/atlassian/callback': 'none',
  'GET /api/beta': 'none',
  'POST /api/beta/apply': 'none',
  'POST /api/beta/confirm': 'none',
  'GET /api/beta/survey-definitions': 'none',
  'POST /api/auth/logout': 'organization',
  'GET /api/auth/me': 'organization',
  'POST /api/session/organization': 'organization',
  'GET /api/suite/apps': 'organization',
  'GET /api/workspaces': 'organization',
  'POST /api/workspaces': 'organization',
  'PATCH /api/workspaces/:ws': 'organization',
  'DELETE /api/workspaces/:ws': 'organization',
  'GET /api/members': 'organization',
  'PATCH /api/members/:id': 'organization',
  'DELETE /api/members/:id': 'organization',
  'GET /api/invitations': 'organization',
  'POST /api/invitations': 'organization',
  'DELETE /api/invitations/:id': 'organization',
  'GET /api/tokens': 'organization',
  'POST /api/tokens': 'organization',
  'DELETE /api/tokens/:id': 'organization',
  'GET /api/beta/surveys': 'organization',
  'POST /api/beta/surveys/:id/answers': 'organization',
  'PUT /api/beta/measurement': 'organization',
  'GET /api/pdi': 'first',
  'GET /api/changes': 'first',
  'POST /api/changes/:change/request-approval': 'first',
  'GET /api/suite-decisions': 'first',
  'POST /api/suite-decisions/refresh': 'first',
  'GET /api/orgs': 'operator',
  'POST /api/orgs': 'operator',
  'POST /api/orgs/:id/erase': 'operator',
  'GET /api/ai-budget': 'operator',
  'PUT /api/ai-budget/:ws': 'operator',
  'GET /api/workspaces-deleted': 'operator',
  'POST /api/workspaces-deleted/restore': 'operator',
  'POST /api/workspaces-deleted/erase': 'operator',
  'GET /api/erasures': 'operator',
  'GET /api/beta/enrollments': 'operator',
  'GET /api/beta/enrollments/:id/answers': 'operator',
  'GET /api/beta/enrollments/:id/usage': 'operator',
  'POST /api/beta/enrollments/:id/approve': 'operator',
  'POST /api/beta/enrollments/:id/reject': 'operator',
  'POST /api/beta/enrollments/:id/reinvite': 'operator',
  'POST /api/beta/enrollments/:id/extend': 'operator',
  'POST /api/beta/enrollments/:id/grace': 'operator',
  'POST /api/webhooks/pdi': 'signed',
  'POST /api/webhooks/channels': 'signed',
  'GET /api/suite/connections': 'signed',
  'GET /api/suite/criteria': 'signed',
  'GET /api/suite/stories/:key': 'signed',
  'GET /api/suite/model-connection/models': 'signed',
  'POST /api/suite/model-connection/check': 'signed',
  'GET /api/suite/model-connection/status': 'signed',
};
/** Of a workspace, but for a machine with the webhook secret (step 6). */
const WEBHOOK = 'POST /webhooks/:source';

/** Bodies that pass validation, so that a refusal is about the organization and not about the body. */
const BODIES: Record<string, object> = {
  'POST /check': { title: 'A task' },
  'POST /decisions': { questionId: 'q', itemKey: 'PAY-123', answer: 'From acme' },
  'POST /items/:key/questions': { text: 'From acme' },
  'POST /items/:key/approve': {},
  'POST /items/:key/ai-review': {},
  'PUT /settings': { project: { key: 'X', name: 'From acme' } },
  'PUT /connections/figma': { token: 'dummy-figma-token-from-acme-x' },
};

describe.each([['files'], ['postgres']] as const)('organizations are kept apart (%s)', (kind) => {
  const skip = kind === 'postgres' && !TEST_DATABASE_URL;
  let dir: string;
  let app: App;
  let base: string;
  let lines: string[] = [];
  let globex: { org: string; ws: string };
  let ann: string;
  let gus: string;
  let eve: string;
  let globexToken: { token: { id: string }; secret: string };
  const saved = process.env.CI_DISABLE_SCHEDULE;

  const call = (session: string, method: string, url: string, payload?: object, headers: Record<string, string> = {}) =>
    app.app.inject({ method: method as 'GET', url, payload, headers: { ...browser(session), ...headers } });
  const get = (session: string, url: string) => call(session, 'GET', url);
  /** Whatever could name globex: its content, organization, workspace. */
  const foreign = () => new RegExp([MARK, globex.org, globex.ws].join('|'), 'i');
  const store = () => app.storage.backend(globex.ws, globex.org);
  /** Everything globex's workspace holds, as stored. */
  const contents = async () => {
    const { documents, logs } = await store().names();
    return JSON.stringify([await Promise.all(documents.sort().map(async (n) => [n, await store().read(n)])), await Promise.all(logs.sort().map(async (l) => [l, await store().tail(l, 10_000)]))]);
  };
  const workspaceRoutes = () =>
    routesOf(app.app.printRoutes({ commonPrefix: false }))
      .filter((r) => r.includes(' /api/w/:ws/'))
      .map((r) => r.replace('/api/w/:ws', ''))
      .filter((r) => r !== WEBHOOK && r !== 'GET /events');
  const fill = (path: string) => path.replace(':key', 'PAY-123').replace(/:[a-zA-Z]+/g, 'x');

  beforeAll(async () => {
    if (skip) return;
    dir = tempDir();
    process.env.CI_DISABLE_SCHEDULE = 'true';
    const fake = fakeAtlassian();
    app = await startAccounts(dir, {
      bootstrapEmail: OP.email,
      operatorEmails: [OP.email!],
      logger: { stream: { write: (l: string) => void lines.push(l) } },
      pdi: { eventsUrl: 'https://pdi.example.com', secret: 'dummy-pdi-secret', fetch: (async () => new Response('{}', { status: 503 })) as typeof fetch },
      ...(kind === 'postgres' && { databaseUrl: await freshSchema('ci_iso') }),
    });
    const loginAs = async (who: Identity) => {
      fake.state.as = who;
      return (await login(app.app)).session!;
    };
    const op = await loginAs(OP);
    const opened = (await call(op, 'POST', '/api/orgs', { name: `Globex ${MARK}`, workspace: { id: 'mobile', name: `Mobile ${MARK}` }, ownerEmail: GUS.email })).json();
    globex = { org: opened.org.id, ws: opened.workspace.id };
    await app.accounts.admit(as(ANN), 'owner');
    await app.accounts.admit(as(GUS), 'owner', globex.org);
    await app.accounts.admit(as(EVE), 'admin');
    await app.accounts.admit(as(EVE), 'owner', globex.org);
    [ann, gus, eve] = [await loginAs(ANN), await loginAs(GUS), await loginAs(EVE)];
    expect((await call(ann, 'POST', '/api/workspaces', { id: 'mobile', name: 'Mobile' })).statusCode).toBe(201);

    // The same project, story, change and decision in both; only globex's text carries the mark.
    for (const [who, ws, text] of [[ann, 'mobile', 'acme'], [gus, globex.ws, MARK]] as const) {
      const w = app.workspaces.get(ws)!;
      expect((await call(who, 'POST', `/api/w/${ws}/analyze`)).statusCode).toBe(200);
      const project = (await w.store.demoContext()) ?? w.engine.state.context!;
      const story = project.requirements.find((r) => r.key === 'PAY-123')!;
      story.labels.push('change:CHG-1');
      story.title = `Story of ${text}`;
      await w.store.saveDemoContext(project);
      expect((await call(who, 'POST', `/api/w/${ws}/analyze`)).statusCode).toBe(200);
      const etag = String((await get(who, `/api/w/${ws}/settings`)).headers.etag);
      expect((await call(who, 'PUT', `/api/w/${ws}/settings`, { project: { key: 'PAY', name: `Project of ${text}` } }, { 'if-match': etag })).statusCode).toBe(200);
      expect((await call(who, 'POST', `/api/w/${ws}/decisions`, { questionId: 'q-1', itemKey: 'PAY-123', answer: `Answer of ${text}` })).statusCode).toBe(200);
      expect((await call(who, 'POST', `/api/w/${ws}/items/PAY-123/questions`, { text: `Question of ${text}` })).statusCode).toBe(200);
    }
    expect((await call(gus, 'POST', '/api/invitations', { role: 'member', email: `new@${MARK}.example` })).statusCode).toBe(201);
    const issued = await call(gus, 'POST', '/api/tokens', { name: `Token ${MARK}`, scope: 'read' });
    expect(issued.statusCode).toBe(201);
    globexToken = issued.json();
    expect(await contents()).toContain(MARK);
    base = await app.app.listen({ port: 0, host: '127.0.0.1' });
  });
  afterAll(async () => {
    if (skip) return;
    await app.app.close();
    vi.unstubAllGlobals();
    removeDir(dir);
    if (kind === 'postgres') await dropSchema('ci_iso');
    if (saved === undefined) delete process.env.CI_DISABLE_SCHEDULE;
    else process.env.CI_DISABLE_SCHEDULE = saved;
  });

  it.skipIf(skip)('ISO-01: lists and counts hold only the own organization', async () => {
    for (const who of [ann, eve]) {
      expect((await get(who, '/api/workspaces')).json()).toEqual([{ id: 'default', name: 'Default' }, { id: 'mobile', name: 'Mobile' }]);
      expect((await get(who, '/api/members')).json().map((m: { name: string }) => m.name).sort()).toEqual([ANN.name, EVE.name, OP.name].sort());
      expect((await get(who, '/api/invitations')).json()).toEqual([]);
      expect((await get(who, '/api/tokens')).json()).toEqual([]);
      const { changes } = (await get(who, '/api/changes')).json() as { changes: { change: string; items: unknown[] }[] };
      expect(changes.map((c) => [c.change, c.items.length])).toEqual([['CHG-1', 1]]);
      // The list of the person's own organizations (decision 3) is the one place another organization shows: only to a member of it.
      const { organizations, ...me } = (await get(who, '/api/auth/me')).json() as { organizations: { id: string; name: string }[] };
      expect(JSON.stringify(me)).not.toMatch(foreign());
      expect(organizations.some((o) => o.id === globex.org), who === eve ? 'eve' : 'ann').toBe(who === eve);
    }
    expect((await get(gus, '/api/workspaces')).json()).toEqual([{ id: globex.ws, name: `Mobile ${MARK}` }]);
    expect((await get(gus, '/api/members')).body).not.toMatch(/Ann Acme|Olga Operator/);
  });

  it.skipIf(skip)("ISO-02: another organization's workspace answers exactly as one that does not exist", async () => {
    const before = await contents();
    for (const route of workspaceRoutes()) {
      const [method, path] = route.split(' ') as [string, string];
      const body = method === 'GET' ? undefined : (BODIES[route] ?? {});
      for (const who of [ann, eve]) {
        const real = await call(who, method, `/api/w/${globex.ws}${fill(path)}`, body);
        const none = await call(who, method, `/api/w/nowhere${fill(path)}`, body);
        expect([404, 422], route).toContain(real.statusCode);
        if (method === 'GET' || BODIES[route]) expect(real.statusCode, route).toBe(404);
        const shape = (r: typeof real, id: string) => [r.statusCode, r.body.replaceAll(id, 'ID').replace(/"requestId":"[^"]*"/, '')];
        expect(shape(real, globex.ws), route).toEqual(shape(none, 'nowhere'));
      }
      // `default` is acme's: for globex the same routes without a workspace do not exist either.
      const twin = await call(gus, method, `/api${fill(path)}`, body);
      expect([404, 422], route).toContain(twin.statusCode);
      if (method === 'GET' || BODIES[route]) expect(twin.statusCode, route).toBe(404);
    }
    for (const [route, kindOf] of Object.entries(GLOBAL)) {
      if (kindOf !== 'first') continue;
      const [method, path] = route.split(' ') as [string, string];
      expect((await call(gus, method, path.replace(':change', 'CHG-1'), method === 'GET' ? undefined : {})).statusCode, route).toBe(404);
    }
    expect(await contents()).toBe(before);
    // globex's organization token reads globex only (its use is noted in globex's audit, so after the check above): acme's workspaces answer as ones that do not exist.
    const bearer = (url: string) => app.app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${globexToken.secret}` } });
    expect((await bearer(`/api/w/${globex.ws}/settings`)).statusCode).toBe(200);
    for (const url of ['/api/w/default/settings', '/api/w/mobile/settings', '/api/settings', '/api/changes']) expect((await bearer(url)).statusCode, url).toBe(404);
    expect((await bearer('/api/workspaces')).body).not.toMatch(/mobile"|default"/);
  });

  it.skipIf(skip)('ISO-03: nothing of another organization can be changed, renamed, deleted or removed', async () => {
    const before = await contents();
    const people = JSON.stringify([app.accounts.members(globex.org), app.accounts.openInvitations(globex.org)]);
    const gusId = app.accounts.members(globex.org).find((m) => m.name === GUS.name)!.id;
    const invitation = app.accounts.openInvitations(globex.org)[0]!.id;
    for (const who of [ann, eve]) {
      expect((await call(who, 'PATCH', `/api/workspaces/${globex.ws}`, { name: 'Taken' })).statusCode).toBe(404);
      expect((await call(who, 'DELETE', `/api/workspaces/${globex.ws}`, { confirm: globex.ws })).statusCode).toBe(404);
      expect((await call(who, 'PATCH', `/api/members/${gusId}`, { role: 'viewer' })).statusCode).toBe(404);
      expect((await call(who, 'DELETE', `/api/members/${gusId}`)).statusCode).toBe(404);
      expect((await call(who, 'DELETE', `/api/invitations/${invitation}`)).statusCode).toBe(404);
      expect((await call(who, 'DELETE', `/api/tokens/${globexToken.token.id}`)).statusCode).toBe(404);
    }
    expect(await contents()).toBe(before);
    expect(JSON.stringify([app.accounts.members(globex.org), app.accounts.openInvitations(globex.org)])).toBe(people);
    expect(app.workspaces.get(globex.ws)!.name).toBe(`Mobile ${MARK}`);
  });

  it.skipIf(skip)('ISO-04: no read, search or export of acme holds anything of globex; the operator routes refuse', async () => {
    const reads = [
      ...workspaceRoutes().filter((r) => r.startsWith('GET ')).flatMap((r) => ['/api', '/api/w/mobile'].map((p) => p + fill(r.slice(4)))),
      ...Object.keys(GLOBAL).filter((r) => r.startsWith('GET ') && !r.includes('/auth/') && !r.includes('/callback')).map((r) => fill(r.slice(4))),
      `/api/suite-decisions?q=${MARK}`,
      '/api/suite-decisions?change=CHG-1',
    ];
    for (const who of [ann, eve]) for (const url of reads) expect((await get(who, url)).body.replaceAll(`q=${MARK}`, ''), url).not.toMatch(foreign());
    for (const [route, kindOf] of Object.entries(GLOBAL)) {
      if (kindOf !== 'operator') continue;
      const [method, path] = route.split(' ') as [string, string];
      const r = await call(ann, method, path.replace(':ws', globex.ws).replace(':id', globex.org), method === 'GET' ? undefined : {});
      expect([403, 404, 422], route).toContain(r.statusCode);
      expect(r.body, route).not.toMatch(new RegExp(MARK));
    }
  });

  it.skipIf(skip)('ISO-05: live updates tell nothing of globex, and end when the person leaves the organization', async () => {
    const open = (session: string, url: string) =>
      new Promise<{ res: IncomingMessage; text: () => string; ended: Promise<void> }>((resolve, reject) => {
        httpGet(`${base}${url}`, { headers: { cookie: session, host: 'localhost:4317' } }, (res) => {
          let text = '';
          res.on('data', (d: Buffer) => (text += d.toString()));
          resolve({ res, text: () => text, ended: new Promise((done) => res.on('close', () => done())) });
        }).on('error', reject);
      });
    expect((await open(eve, `/api/w/${globex.ws}/events`)).res.statusCode).toBe(404);
    const streams = await Promise.all(['/api/events', '/api/w/mobile/events'].map((u) => open(eve, u)));
    expect((await call(gus, 'POST', `/api/w/${globex.ws}/analyze`)).statusCode).toBe(200);
    await new Promise((r) => setTimeout(r, 100));
    expect(streams.map((s) => s.text())).toEqual(['', '']);
    expect((await call(ann, 'POST', '/api/w/mobile/analyze')).statusCode).toBe(200);
    await vi.waitFor(() => expect(streams[1]!.text()).toContain('event: analysis'));

    const member = app.accounts.members().find((m) => m.name === EVE.name)!.id;
    expect((await call(ann, 'DELETE', `/api/members/${member}`)).statusCode).toBe(204);
    const seen = streams[1]!.text();
    expect((await call(ann, 'POST', '/api/w/mobile/analyze')).statusCode).toBe(200);
    await streams[1]!.ended;
    expect(streams[1]!.text(), 'nothing after the person left').toBe(seen);
    streams[0]!.res.destroy();
    await app.accounts.admit(as(EVE), 'admin');
  });

  it.skipIf(skip)('ISO-06: every route has its isolation case', () => {
    const routes = routesOf(app.app.printRoutes({ commonPrefix: false })).filter((r) => r.includes(' /api/'));
    const ofWorkspace = new Set(routes.filter((r) => r.includes(' /api/w/:ws/')).map((r) => r.replace('/api/w/:ws', '/api')));
    const global = routes.filter((r) => !r.includes(' /api/w/:ws/') && !ofWorkspace.has(r));
    expect(ofWorkspace.size).toBeGreaterThan(30);
    expect(global.filter((r) => !GLOBAL[r]), 'a new route: say in GLOBAL how it keeps organizations apart').toEqual([]);
    expect(Object.keys(GLOBAL).filter((r) => !global.includes(r)), 'routes that no longer exist').toEqual([]);
  });

  it.skipIf(skip)('ISO-07: what acme does writes nothing of globex to the server log; health tells no analysis state', async () => {
    lines = [];
    for (const url of ['/api/workspaces', '/api/w/mobile/analysis', '/api/changes', '/api/members', '/api/w/nowhere/settings']) await get(ann, url);
    await call(ann, 'POST', '/api/w/mobile/analyze');
    await app.settle();
    expect(lines.length).toBeGreaterThan(5);
    expect(lines.join('')).not.toMatch(foreign());
    const health = (await get(ann, '/api/health')).json();
    expect(health).toMatchObject({ ok: true });
    expect(health).not.toHaveProperty('running');
    expect(health).not.toHaveProperty('analysisFailed');
  });

  it.skipIf(skip)("ISO-08: the store itself gives nothing of globex's workspace in another organization's scope", async () => {
    const before = await contents();
    const wrong = app.storage.backend(globex.ws);
    expect(await wrong.names()).toEqual({ documents: [], logs: [] });
    expect(await wrong.read('settings.json')).toBeUndefined();
    expect(await wrong.tail('audit', 10)).toEqual([]);
    await expect(wrong.write('settings.json', { taken: true })).rejects.toThrow();
    expect(await wrong.dropEntries('audit', {})).toBe(0);
    await wrong.remove('settings.json');
    await wrong.erase();
    expect(await contents()).toBe(before);
  });
});
