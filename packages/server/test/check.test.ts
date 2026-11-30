import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { InjectOptions } from 'fastify';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp, CHECKS_PER_MINUTE, type AppOptions } from '../src/app.js';
import type { AiPlatformConfig } from '../src/ai-budget.js';
import { ADA, browser, fakeAtlassian, login, startAccounts } from './accounts-helpers.js';

/** The pre-check of a task given as text (POST /api/check, TODO "prekontrola zlecenia"): stateless, a read. */
const dirs: string[] = [];
let app: Awaited<ReturnType<typeof buildApp>> | undefined;
const saved = process.env.CI_DISABLE_SCHEDULE;
process.env.CI_DISABLE_SCHEDULE = 'true';

const start = async (opts: Partial<AppOptions> = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'ci-check-'));
  dirs.push(dir);
  app = await buildApp({ dataDir: dir, adminToken: '', readToken: '', allowedHosts: [], allowedOrigins: [], pdi: { eventsUrl: '', secret: '' }, aiPlatform: false, ...opts });
  return { ...app, dir };
};
afterEach(async () => {
  await app?.app.close();
  app = undefined;
  vi.unstubAllGlobals();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
afterAll(() => {
  if (saved === undefined) delete process.env.CI_DISABLE_SCHEDULE;
  else process.env.CI_DISABLE_SCHEDULE = saved;
});

const call = (o: InjectOptions) => app!.app.inject(o);
const check = (payload: object, o: Partial<InjectOptions> = {}) => call({ method: 'POST', url: '/api/check', payload, ...o });

/** Every file under `dir` with its SHA-256: the store's state as bytes. */
function filesOf(dir: string, base = dir): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) Object.assign(out, filesOf(p, base));
    else out[p.slice(base.length)] = createHash('sha256').update(readFileSync(p)).digest('hex');
  }
  return out;
}

const COMPLETE = {
  title: 'Export audit log as CSV',
  type: 'task',
  description: 'Add a CSV export of the audit log to the admin API endpoint GET /admin/audit.csv.',
  acceptanceCriteria: ['Given an admin, when they call GET /admin/audit.csv, then they get the entries as CSV', 'Given a non-admin, when they call it, then they get 403'],
};

describe('the request', () => {
  it.each([
    ['no title', {}],
    ['an empty title', { title: '' }],
    ['a blank title', { title: '   ' }],
    ['an unknown field', { title: 'T', workspaceId: 'x' }],
    ['a title too long', { title: 'x'.repeat(301) }],
    ['a description too long', { title: 'T', description: 'x'.repeat(20_001) }],
    ['an unknown type', { title: 'T', type: 'initiative' }],
    ['too many criteria', { title: 'T', acceptanceCriteria: Array.from({ length: 51 }, (_, i) => `AC ${i}`) }],
    ['a criterion that is not text', { title: 'T', acceptanceCriteria: [1] }],
    ['a key that is not a key', { title: 'T', relatedKeys: ['../etc'] }],
    ['ai that is not a boolean', { title: 'T', ai: 'yes' }],
  ])('CHK-01: is refused with %s (422, problem+json)', async (_, payload) => {
    await start();
    const r = await check(payload);
    expect(r.statusCode).toBe(422);
    expect(r.headers['content-type']).toMatch(/problem\+json/);
  });
});

describe('the answer', () => {
  it('CHK-02: a task without acceptance criteria is not ready, with blocking findings, evidence and questions with options', async () => {
    await start();
    const r = await check({ title: 'Add payment retry', description: 'When the payment fails, retry it.' });
    expect(r.statusCode).toBe(200);
    const b = r.json();
    expect(b).toMatchObject({ draftKey: 'DRAFT-1', readiness: 'not_ready', conflicts: [], ai: { used: false } });
    const rules = b.blocking.map((f: { rule: string }) => f.rule);
    expect(rules).toEqual(expect.arrayContaining(['REQ-001', 'ERR-001', 'ARCH-001']));
    const err = b.blocking.find((f: { rule: string }) => f.rule === 'ERR-001');
    expect(err).toMatchObject({ severity: 'critical', title: 'Retry failure behavior undefined', question: 'What should happen if retry fails?' });
    // Evidence quotes the task and the workspace's sources (the demo's Confluence page).
    expect(err.evidence).toEqual(expect.arrayContaining([expect.objectContaining({ source: 'jira', excerpt: 'Add payment retry When the payment fails, retry it.' }), expect.objectContaining({ source: 'confluence', title: 'Retry Policy (2025)' })]));
    const q = b.questions.find((x: { rule: string }) => x.rule === 'ERR-001');
    expect(q).toEqual({ id: 'q:ERR-001:DRAFT-1', text: 'What should happen if retry fails?', options: ['Show failure state with support contact', 'Offer a different payment method', 'Allow another retry later'], rule: 'ERR-001' });
  });

  it('CHK-03: a complete task has no blockers; criteria may come as one text, a line each', async () => {
    await start();
    const b = (await check(COMPLETE)).json();
    expect(b).toMatchObject({ readiness: 'ready', blocking: [], conflicts: [] });
    const asText = (await check({ ...COMPLETE, acceptanceCriteria: COMPLETE.acceptanceCriteria.map((x) => `- ${x}`).join('\n') })).json();
    expect(asText).toMatchObject({ readiness: 'ready', blocking: [] });
    const without = (await check({ ...COMPLETE, type: 'story', acceptanceCriteria: [] })).json();
    expect(without.readiness).toBe('not_ready');
  });

  it('CHK-04: what the task states against an active decision shows as a conflict and makes it not ready', async () => {
    await start();
    const item = (await call({ method: 'GET', url: '/api/items/PAY-125' })).json().item;
    const f = item.findings.find((x: { ruleId: string }) => x.ruleId === 'ERR-001');
    const d = await call({ method: 'POST', url: '/api/decisions', payload: { questionId: f.question.id, findingId: f.id, itemKey: 'PAY-125', question: f.question.text, topic: f.question.topic, answer: 'Up to 3 retry attempts', decidedBy: 'Anna' } });
    expect(d.statusCode).toBe(200);
    const decisionId = d.json().decision.id;

    const b = (await check({ ...COMPLETE, title: 'Retry card payments automatically', type: 'story', description: 'The payment is retried up to 5 times.', relatedKeys: ['PAY-110', 'NOPE-1'] })).json();
    expect(b.readiness).toBe('not_ready');
    expect(b.conflicts).toEqual([
      {
        decisionId,
        itemKey: 'PAY-125',
        topic: f.question.topic,
        question: f.question.text,
        answer: 'Up to 3 retry attempts',
        quote: expect.stringContaining('Up to 3 retry attempts'),
        taskQuote: 'The payment is retried up to 5 times.',
        why: expect.stringMatching(/^The task sets payment retry limit to 5; the decision on PAY-125 \(Anna, \d{4}-\d\d-\d\d\) set it to 3\.$/),
        // PAY-125 is under the epic the task names.
        related: true,
      },
    ]);
    expect(b.related).toEqual([{ key: 'PAY-110', type: 'epic', title: 'Payment Reliability', readiness: 'needs_attention' }]);
    expect(b.notes).toContain("Not in this workspace's sources, so not used: NOPE-1.");

    // The same value as the decision is no conflict.
    expect((await check({ ...COMPLETE, description: 'The payment is retried up to 3 times.' })).json().conflicts).toEqual([]);
  });

  it('CHK-05: writes nothing — the store is byte for byte the same, the analysis in memory is the same', async () => {
    const { dir, engine } = await start();
    await call({ method: 'GET', url: '/api/analysis' });
    const before = filesOf(dir);
    const result = engine.state.result;
    const decisions = (await call({ method: 'GET', url: '/api/decisions' })).body;
    for (const payload of [{ title: 'Add payment retry', description: 'When the payment fails, retry it.' }, COMPLETE, { title: 'Retry', description: 'The payment is retried up to 5 times.', ai: true, relatedKeys: ['PAY-125'] }])
      expect((await check(payload)).statusCode).toBe(200);
    expect((await call({ method: 'POST', url: '/api/w/default/check', payload: COMPLETE })).statusCode).toBe(200);
    expect(filesOf(dir)).toEqual(before);
    expect(engine.state.result).toBe(result);
    expect(engine.state.result!.items.some((i) => i.key.startsWith('DRAFT-'))).toBe(false);
    expect((await call({ method: 'GET', url: '/api/decisions' })).body).toBe(decisions);
  });
});

describe('the AI review', () => {
  it('CHK-06: without a provider it is skipped with a note; switched off by the workspace likewise', async () => {
    await start();
    const b = (await check({ ...COMPLETE, ai: true })).json();
    expect(b.ai).toEqual({ used: false });
    expect(b.notes).toContain('AI review skipped: no AI provider is configured for this workspace.');
  });

  it('CHK-06b: a task (not a story or bug) gets the rules only, as in an analysis', async () => {
    const calls = fakeModel();
    await start({ aiPlatform: platform });
    const b = (await check({ ...COMPLETE, ai: true })).json();
    expect(calls).toHaveLength(0);
    expect(b.ai).toEqual({ used: false });
    expect(b.notes).toEqual(['AI review skipped: it reviews stories and bugs, not a task.']);
  });

  /** An OpenAI-compatible endpoint that finds one gap, quoting the task; 1000/500 tokens a call. */
  function fakeModel() {
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL | Request) => {
        calls.push(String(url));
        const content = JSON.stringify({
          findings: [{ category: 'AMBIGUITY', severity: 'critical', dimension: 'requirements', title: 'Export size limit undefined', explanation: 'Nothing says how many entries one export may hold.', evidence: [{ ref: 'S1', quote: 'CSV export of the audit log' }], question: { text: 'How many entries may one export hold?', options: ['10 000', 'All'], topic: 'export' } }],
          challenges: [],
          answers: [],
        });
        return new Response(JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 1000, completion_tokens: 500 } }), { status: 200, headers: { 'content-type': 'application/json' } });
      }),
    );
    return calls;
  }
  const platform: AiPlatformConfig = {
    provider: { provider: 'custom', model: 'platform-model', baseUrl: 'https://ai.platform.example/v1' },
    defaultLimitUsd: 0.003,
    prices: { 'custom/platform-model': { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } },
  };

  const STORY = { ...COMPLETE, type: 'story', ai: true };

  it("CHK-07: reviews only the draft, counts against the workspace's AI limit, records the call, and stops at the limit", async () => {
    const calls = fakeModel();
    const { dir } = await start({ aiPlatform: platform, adminToken: 'dummy-admin-token' });
    const admin = { authorization: 'Bearer dummy-admin-token' };
    await call({ method: 'GET', url: '/api/analysis', headers: admin });
    expect(calls).toHaveLength(0);
    const before = filesOf(dir);

    const b = (await check(STORY, { headers: admin })).json();
    expect(calls).toEqual(['https://ai.platform.example/v1/chat/completions']);
    expect(b.ai).toEqual({ used: true, provider: 'custom', model: 'platform-model' });
    expect(b.readiness).toBe('needs_attention');
    expect(b.attention.find((f: { rule: string }) => f.rule === 'AI-001')).toMatchObject({ title: 'Export size limit undefined', evidence: [expect.objectContaining({ excerpt: 'CSV export of the audit log' })] });
    expect(b.questions).toContainEqual(expect.objectContaining({ text: 'How many entries may one export hold?', options: ['10 000', 'All'], rule: 'AI-001' }));
    const budget = (await call({ method: 'GET', url: '/api/ai-budget', headers: admin })).json();
    expect(budget.workspaces[0]).toMatchObject({ workspace: 'default', calls: 1, spentUsd: 0.002 });
    const audit = (await call({ method: 'GET', url: '/api/audit', headers: admin })).json() as { kind: string; summary: string }[];
    expect(audit.filter((a) => a.kind === 'ai_call').map((a) => a.summary)).toEqual(['AI pre-check of a task (not stored): 1 findings, 0 questions']);
    // Besides the AI call's record and its spend, the workspace's data is unchanged.
    const after = filesOf(dir);
    const changed = Object.keys(after).filter((k) => after[k] !== before[k]);
    expect(changed.every((k) => /audit|_platform/.test(k))).toBe(true);

    await check(STORY, { headers: admin });
    expect(calls).toHaveLength(2);
    const stopped = (await check(STORY, { headers: admin })).json();
    expect(calls).toHaveLength(2);
    expect(stopped.ai).toEqual({ used: false });
    expect(stopped.notes).toEqual([expect.stringMatching(/^AI review skipped: AI paused: this workspace reached its monthly AI limit/)]);
  });
});

describe('who may check', () => {
  const read = { authorization: 'Bearer reader-token' };

  it('CHK-08: with CI_READ_TOKEN the read token (or the admin token) is needed, and suffices from another machine', async () => {
    await start({ readToken: 'reader-token', adminToken: 'admin-token' });
    const none = await check(COMPLETE);
    expect(none.statusCode).toBe(401);
    expect(none.headers['www-authenticate']).toMatch(/Bearer/);
    expect((await check(COMPLETE, { headers: { authorization: 'Bearer wrong' } })).statusCode).toBe(401);
    expect((await check(COMPLETE, { headers: read, remoteAddress: '10.0.0.5' })).statusCode).toBe(200);
    expect((await check(COMPLETE, { headers: { authorization: 'Bearer admin-token' }, remoteAddress: '10.0.0.5' })).statusCode).toBe(200);
    expect((await call({ method: 'POST', url: '/api/w/default/check', payload: COMPLETE, headers: read })).statusCode).toBe(200);
    // The read token still changes nothing.
    expect((await call({ method: 'POST', url: '/api/analyze', headers: read })).statusCode).toBe(401);
  });

  it('CHK-09: without any token it is open like every read; a foreign Origin is refused', async () => {
    await start({ adminToken: 'admin-token' });
    expect((await check(COMPLETE, { remoteAddress: '10.0.0.5' })).statusCode).toBe(200);
    expect((await check(COMPLETE, { headers: { origin: 'https://evil.example' } })).statusCode).toBe(403);
  });

  it(`CHK-10: at most ${CHECKS_PER_MINUTE} checks a minute per client`, async () => {
    await start();
    for (let i = 0; i < CHECKS_PER_MINUTE; i++) expect((await check({ title: `T${i}` })).statusCode).toBe(200);
    const r = await check({ title: 'one more' });
    expect(r.statusCode).toBe(429);
    expect(r.headers['retry-after']).toBe('60');
    expect((await check({ title: 'elsewhere' }, { remoteAddress: '10.0.0.7' })).statusCode).toBe(200);
  });

  it('CHK-11: accounts mode: a Viewer checks with a session, a machine with the read token; nobody without either', async () => {
    const fake = fakeAtlassian();
    const dir = mkdtempSync(join(tmpdir(), 'ci-check-'));
    dirs.push(dir);
    app = await startAccounts(dir, { bootstrapEmail: ADA.email, readToken: 'reader-token', aiPlatform: false });
    const owner = (await login(app.app)).session!;
    await app.accounts.admit({ provider: 'atlassian', subject: 'acc-vic', name: 'Vic Viewer', email: '' }, 'viewer');
    fake.state.as = { account_id: 'acc-vic', name: 'Vic Viewer' };
    const viewer = (await login(app.app)).session!;
    expect(owner).toBeTruthy();
    expect((await check(COMPLETE, { headers: browser(viewer) })).statusCode).toBe(200);
    expect((await call({ method: 'POST', url: '/api/w/default/check', payload: COMPLETE, headers: browser(viewer) })).statusCode).toBe(200);
    // A browser's POST with a session carries our Origin.
    expect((await check(COMPLETE, { headers: { ...browser(viewer), origin: 'https://evil.example' } })).statusCode).toBe(403);
    expect((await check(COMPLETE, { headers: read })).statusCode).toBe(200);
    expect((await check(COMPLETE)).statusCode).toBe(401);
  });
});
