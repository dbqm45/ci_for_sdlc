import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CommentFindingsInput, CommentFindingsOutput, RawComment, SemanticAnalyzer } from '@ci/core';
import { buildApp } from '../src/app.js';
import { putSettings } from './helpers.js';
import { acceptedFindings, decideCommentFinding, mergeFindings, refreshCommentFindings, type StoredCommentFinding } from '../src/comment-findings.js';
import { Engine } from '../src/engine.js';
import { requiredRole } from '../src/roles.js';
import { DEFAULT_SETTINGS, Store, type Settings } from '../src/store.js';

// AN12 step 3b (pdi docs/plan-an12-ustalenia-z-komentarzy.md): DI Definition reads a story's Jira comments, the model
// proposes findings with a quote, a Member accepts or strikes them. Only the findings are stored (decision 6), the model
// reads only comments that changed (decision 7), and only a person decides (decision 3).

const settingsWith = (patch: (s: Settings) => void) => {
  const s = structuredClone(DEFAULT_SETTINGS);
  s.mode = 'live';
  s.integrations.jira = { enabled: true, baseUrl: 'https://acme.atlassian.net', email: 'bot@acme.test', projectKey: 'PAY', readComments: true };
  patch(s);
  return s;
};
const story = (key: string, updatedAt: string) => ({ key, type: 'story' as const, title: `Story ${key}`, updatedAt }) as never;

const COMMENTS: RawComment[] = [
  { author: 'renovate[bot]', date: '2026-12-13T09:00:00.000+0100', body: 'Bump deps' },
  { author: 'Anna Nowak', date: '2026-12-14T10:00:00.000+0100', body: 'Skanowanie karty aparatem odrzuciliśmy — klient wpisuje numer ręcznie. Pytania: anna@example.com' },
  { author: 'Piotr', date: '2026-12-15T10:00:00.000+0100', body: '+1' },
];

let dir: string;
let store: Store;
let calls: CommentFindingsInput[];
let reply: (input: CommentFindingsInput) => Promise<CommentFindingsOutput>;
const analyzer: SemanticAnalyzer = {
  provider: 'fake',
  model: 'reader',
  analyze: async () => ({ findings: [], challenges: [] }),
  extractCommentFindings: async (input) => {
    calls.push(input);
    return reply(input);
  },
};
const goodReply = async () => ({
  findings: [
    { kind: 'rejected', ref: '#2', quote: 'Skanowanie karty aparatem odrzuciliśmy', text: 'Skanowanie karty aparatem odrzucone.' },
    { kind: 'decision', ref: '#2', quote: 'The team agreed on CSV export', text: 'Eksport CSV.' },
  ],
  usage: { inputTokens: 50, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 },
});

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ci-comments-'));
  store = new Store(dir);
  await store.init();
  calls = [];
  reply = goodReply;
});
afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

describe('reading the comments (refreshCommentFindings)', () => {
  const run = (requirements: never[], read = async (_k: string) => COMMENTS, settings = settingsWith(() => undefined)) =>
    refreshCommentFindings({ store, settings, context: { requirements }, analyzer, readComments: read, now: () => '2026-12-30T10:00:00.000Z' });

  it('CF-01: a proposal keeps its quote, comment number, author and day; the e-mail never reaches the model or the store', async () => {
    const out = await run([story('PAY-1', 'u1')]);
    expect(out).toEqual({ read: 1, modelCalls: 1, errors: 0 });
    expect(calls[0]!.comments).toEqual([{ n: 2, author: 'Anna Nowak', date: '2026-12-14', body: 'Skanowanie karty aparatem odrzuciliśmy — klient wpisuje numer ręcznie. Pytania: [email]' }]);
    const state = (await store.commentFindings())['PAY-1']!;
    expect(state.findings).toEqual([
      expect.objectContaining({ kind: 'rejected', text: 'Skanowanie karty aparatem odrzucone.', status: 'proposed', source: { kind: 'comment', ref: '#2', author: 'Anna Nowak', at: '2026-12-14', quote: 'Skanowanie karty aparatem odrzuciliśmy' } }),
    ]);
    expect(state.rejected).toEqual({ not_in_comment: 1 });
    expect(state.dropped).toEqual({ bot: 1, ack: 1 });
    // Decision 6: no comment text is stored, only the quote of an item.
    const raw = readdirSync(dir).map((f) => readFileSync(join(dir, f), 'utf8')).join('\n');
    expect(raw).not.toContain('klient wpisuje numer');
    expect(raw).not.toContain('anna@example.com');
  });

  it('CF-02: an unchanged issue is not read; changed issue with the same filtered comments does not call the model', async () => {
    const read = vi.fn(async () => COMMENTS);
    await run([story('PAY-1', 'u1')], read);
    await run([story('PAY-1', 'u1')], read);
    expect(read).toHaveBeenCalledTimes(1);
    const out = await run([story('PAY-1', 'u2')], async () => [...COMMENTS, { author: 'Ola', date: '2026-12-16', body: 'thanks' }]);
    expect(out).toEqual({ read: 1, modelCalls: 0, errors: 0 });
    expect(calls).toHaveLength(1);
    const out2 = await run([story('PAY-1', 'u3')], async () => [...COMMENTS, { author: 'Ola', date: '2026-12-16', body: 'Bez eksportu CSV.' }]);
    expect(out2.modelCalls).toBe(1);
  });

  it('CF-03: off without the switch, in the demo, or without a model; no Jira request is made', async () => {
    const read = vi.fn(async () => COMMENTS);
    expect(await run([story('PAY-1', 'u1')], read, settingsWith((s) => (s.integrations.jira.readComments = undefined)))).toMatchObject({ skipped: 'off' });
    expect(await run([story('PAY-1', 'u1')], read, settingsWith((s) => (s.mode = 'demo')))).toMatchObject({ skipped: 'off' });
    const none = await refreshCommentFindings({ store, settings: settingsWith(() => undefined), context: { requirements: [story('PAY-1', 'u1')] }, readComments: read });
    expect(none).toMatchObject({ skipped: 'no_model' });
    expect(read).not.toHaveBeenCalled();
  });

  it('CF-04: only stories and bugs, at most 40 in one pass', async () => {
    const reqs = [{ key: 'PAY-0', type: 'epic', title: 'E', updatedAt: 'u' }, ...Array.from({ length: 45 }, (_, i) => story(`PAY-${i + 1}`, 'u'))] as never[];
    const read = vi.fn(async () => [] as RawComment[]);
    expect((await run(reqs, read)).read).toBe(40);
    expect(read).not.toHaveBeenCalledWith('PAY-0');
  });

  it('CF-05: a failure is kept for the story and tried again; the earlier findings stay', async () => {
    await run([story('PAY-1', 'u1')]);
    reply = async () => {
      throw new Error('gateway timeout');
    };
    const out = await run([story('PAY-1', 'u2')], async () => [...COMMENTS, { author: 'Ola', date: '2026-12-16', body: 'Nowe ustalenie.' }]);
    expect(out.errors).toBe(1);
    const state = (await store.commentFindings())['PAY-1']!;
    expect(state.error).toBe('gateway timeout');
    expect(state.issueUpdated).toBeUndefined();
    expect(state.findings).toHaveLength(1);
    reply = goodReply;
    expect((await run([story('PAY-1', 'u2')], async () => [...COMMENTS, { author: 'Ola', date: '2026-12-16', body: 'Nowe ustalenie.' }])).modelCalls).toBe(1);
    expect((await store.commentFindings())['PAY-1']!.error).toBeUndefined();
  });

  it('CF-06: a decided finding survives a new reading; a struck one is not proposed again; an undecided one goes when not found', async () => {
    await run([story('PAY-1', 'u1')]);
    const [f] = (await store.commentFindings())['PAY-1']!.findings;
    await decideCommentFinding(store, 'PAY-1', f!.id, 'strike', { name: 'Marek' });
    await run([story('PAY-1', 'u2')], async () => [...COMMENTS, { author: 'Ola', date: '2026-12-16', body: 'Coś nowego.' }]);
    const after = (await store.commentFindings())['PAY-1']!.findings;
    expect(after).toEqual([expect.objectContaining({ id: f!.id, status: 'struck', decidedBy: { name: 'Marek' } })]);
    reply = async () => ({ findings: [] });
    await run([story('PAY-1', 'u3')], async () => [...COMMENTS, { author: 'Ola', date: '2026-12-17', body: 'Jeszcze coś.' }]);
    expect((await store.commentFindings())['PAY-1']!.findings).toHaveLength(1);
  });
});

describe('merging and deciding', () => {
  const p = (id: string) => ({ id, kind: 'rejected' as const, text: `t${id}`, source: { kind: 'comment' as const, ref: '#1', author: 'A', at: '2026-12-14', quote: `q${id}` } });
  const s = (id: string, status: StoredCommentFinding['status']): StoredCommentFinding => ({ ...p(id), status, proposedAt: 'then' });

  it('CF-10: accepted and struck stay; a still-proposed one keeps its first time; a new one is added', () => {
    expect(mergeFindings([s('a', 'accepted'), s('b', 'struck'), s('c', 'proposed'), s('d', 'proposed')], [p('b'), p('c'), p('e')], 'now')).toEqual([
      s('a', 'accepted'),
      s('b', 'struck'),
      { ...p('c'), status: 'proposed', proposedAt: 'then' },
      { ...p('e'), status: 'proposed', proposedAt: 'now' },
    ]);
  });

  it('CF-11: accept, then undo, then strike; deciding twice is a conflict; unknown is 404', async () => {
    await store.updateCommentFindings((all) => void (all['PAY-1'] = { findings: [s('cf:1', 'proposed')] }));
    expect(await decideCommentFinding(store, 'PAY-1', 'cf:1', 'accept', { name: 'Marek', id: 'sub-1' }, '2026-12-30T10:00:00.123Z')).toMatchObject({ status: 'accepted', decidedBy: { name: 'Marek', id: 'sub-1' } });
    await expect(decideCommentFinding(store, 'PAY-1', 'cf:1', 'strike', { name: 'Ola' })).rejects.toMatchObject({ statusCode: 409 });
    expect(await decideCommentFinding(store, 'PAY-1', 'cf:1', 'undo', { name: 'Marek' })).toEqual(s('cf:1', 'proposed'));
    await expect(decideCommentFinding(store, 'PAY-1', 'cf:1', 'undo', { name: 'Marek' })).rejects.toMatchObject({ statusCode: 409 });
    await expect(decideCommentFinding(store, 'PAY-1', 'cf:2', 'accept', { name: 'Marek' })).rejects.toMatchObject({ statusCode: 404 });
    await expect(decideCommentFinding(store, 'PAY-9', 'cf:1', 'accept', { name: 'Marek' })).rejects.toMatchObject({ statusCode: 404 });
  });

  it('CF-12: accepted findings are valid against the contract (di-contract 0.46.0 story.schema.json)', async () => {
    const schema = JSON.parse(readFileSync(new URL('../../core/test/fixtures/pdi-contract/0.46.0/story.schema.json', import.meta.url), 'utf8'));
    const example = JSON.parse(readFileSync(new URL('../../core/test/fixtures/pdi-contract/0.46.0/story.json', import.meta.url), 'utf8'));
    const validate = new Ajv2020({ strict: false }).compile(schema);
    const findings = acceptedFindings({
      findings: [
        { ...s('cf:1', 'accepted'), decidedBy: { name: 'Marek', id: 'sub-1' }, decidedAt: '2026-12-30T10:00:00.123Z' },
        { ...s('cf:2', 'proposed') },
        { ...s('cf:3', 'struck'), decidedBy: { name: 'Ola' }, decidedAt: '2026-12-30T10:00:00.000Z' },
      ],
    });
    expect(findings).toEqual([{ kind: 'rejected', text: 'tcf:1', source: p('cf:1').source, accepted_by: { name: 'Marek', id: 'sub-1' }, accepted_at: '2026-12-30T10:00:00Z' }]);
    expect(validate({ ...example, findings }), JSON.stringify(validate.errors)).toBe(true);
  });
});

describe('the engine starts a pass after an analysis', () => {
  const ENV = ['JIRA_API_TOKEN', 'CI_DISABLE_SCHEDULE'] as const;
  const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
  afterEach(() => {
    for (const k of ENV) (saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]));
  });

  it('CF-20: Jira search, then the comments of each story, read only; the event names how many were read', async () => {
    process.env.JIRA_API_TOKEN = 'jira-tok';
    const urls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        urls.push(`${init?.method ?? 'GET'} ${url}`);
        const body = url.includes('/search/jql')
          ? { issues: [{ key: 'PAY-1', fields: { summary: 'Pay', issuetype: { name: 'Story' }, updated: '2026-12-29T10:00:00.000+0000' } }] }
          : url.includes('/comment')
            ? { comments: [{ author: { displayName: 'Anna Nowak' }, created: '2026-12-14T10:00:00.000+0100', body: 'Skanowanie karty aparatem odrzuciliśmy.' }], startAt: 0, total: 1 }
            : [];
        return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
      }),
    );
    await store.saveSettings(settingsWith(() => undefined));
    reply = async () => ({ findings: [{ kind: 'rejected', ref: '#1', quote: 'Skanowanie karty aparatem odrzuciliśmy', text: 'Skanowanie karty odrzucone.' }] });
    const engine = new Engine(store);
    vi.spyOn(engine, 'aiAnalyzer').mockResolvedValue({ analyzer, prices: {}, source: 'own' });
    const events: unknown[] = [];
    engine.on('comments', (e) => events.push(e));
    await engine.analyze('test');
    await engine.commentsRun;
    expect(urls).toContain('GET https://acme.atlassian.net/rest/api/3/issue/PAY-1/comment?orderBy=created&startAt=0&maxResults=100');
    expect(urls.every((u) => u.startsWith('GET '))).toBe(true);
    expect(events).toEqual([{ read: 1, modelCalls: 1 }]);
    expect((await store.commentFindings())['PAY-1']!.findings).toHaveLength(1);
    engine.stop();
  });
});

describe('the engine pass without Jira credentials', () => {
  it('CF-21: the pass stops with an audit note and the analysis is not held', async () => {
    const saved = process.env.JIRA_API_TOKEN;
    delete process.env.JIRA_API_TOKEN;
    try {
      const engine = new Engine(store);
      const s = settingsWith(() => undefined);
      (engine as unknown as { startCommentFindings: (...a: unknown[]) => void }).startCommentFindings(s, { requirements: [story('PAY-1', 'u1')] }, analyzer);
      expect(await engine.commentsRun).toBeUndefined();
      expect(engine.commentsRun).toBeUndefined();
      const audit = await store.auditLog();
      expect(audit.map((e) => [e.kind, e.summary])).toContainEqual(['comment_finding', "Reading stories' comments failed: Missing environment variable JIRA_API_TOKEN"]);
      engine.stop();
    } finally {
      if (saved !== undefined) process.env.JIRA_API_TOKEN = saved;
    }
  });
});

describe('routes', () => {
  let ctx: Awaited<ReturnType<typeof buildApp>>;
  let appDir: string;
  let key: string;
  beforeAll(async () => {
    appDir = mkdtempSync(join(tmpdir(), 'ci-comments-app-'));
    ctx = await buildApp({ dataDir: appDir });
    const res = await ctx.app.inject({ method: 'GET', url: '/api/analysis' });
    key = res.json().items.find((i: { type: string }) => i.type === 'story').key;
    await ctx.store.updateCommentFindings((all) => {
      all[key] = { readAt: '2026-12-30T10:00:00.000Z', findings: [{ id: 'cf:abc123', kind: 'non_goal', text: 'Bez CSV.', source: { kind: 'comment', ref: '#4', author: 'Ola', at: '2026-12-14', quote: 'bez CSV' }, status: 'proposed', proposedAt: '2026-12-30T10:00:00.000Z' }] };
    });
  });
  afterAll(async () => {
    await ctx.app.close();
    rmSync(appDir, { recursive: true, force: true });
  });

  it('CF-30: the story screen gets its findings; a Member accepts, the audit log says so', async () => {
    const item = (await ctx.app.inject({ method: 'GET', url: `/api/items/${key}` })).json();
    expect(item.commentFindings).toMatchObject({ readAt: '2026-12-30T10:00:00.000Z', findings: [{ id: 'cf:abc123', status: 'proposed' }] });
    const res = await ctx.app.inject({ method: 'POST', url: `/api/items/${key}/comment-findings/cf:abc123`, payload: { action: 'accept', by: 'Marek' } });
    expect(res.statusCode).toBe(200);
    expect(res.json().finding).toMatchObject({ status: 'accepted', decidedBy: { name: 'Marek' } });
    const again = await ctx.app.inject({ method: 'POST', url: `/api/items/${key}/comment-findings/cf:abc123`, payload: { action: 'accept', by: 'Ola' } });
    expect(again.statusCode).toBe(409);
    const audit = (await ctx.app.inject({ method: 'GET', url: '/api/audit' })).json();
    const entries = Array.isArray(audit) ? audit : audit.entries;
    expect(entries.some((e: { kind: string; summary: string }) => e.kind === 'comment_finding' && e.summary === `${key}: finding from comment #4 accepted (non_goal)`)).toBe(true);
  });

  it('CF-31: an unknown id is 404, a bad id or action 422; the route needs the Member role', async () => {
    expect((await ctx.app.inject({ method: 'POST', url: `/api/items/${key}/comment-findings/cf:zzz999`, payload: { action: 'strike' } })).statusCode).toBe(404);
    expect((await ctx.app.inject({ method: 'POST', url: `/api/items/${key}/comment-findings/x`, payload: { action: 'strike' } })).statusCode).toBe(422);
    expect((await ctx.app.inject({ method: 'POST', url: `/api/items/${key}/comment-findings/cf:abc123`, payload: { action: 'add' } })).statusCode).toBe(422);
    // The same route under a workspace's address (/api/w/default is /api).
    expect((await ctx.app.inject({ method: 'POST', url: `/api/w/default/items/${key}/comment-findings/cf:zzz999`, payload: { action: 'undo' } })).statusCode).toBe(404);
    expect(requiredRole('POST', `/items/${key}/comment-findings/cf:abc123`)).toBe('member');
  });

  it('CF-32: the Jira settings take the switch', async () => {
    const res = await putSettings(ctx.app, { integrations: { jira: { readComments: true } } });
    expect(res.statusCode).toBe(200);
    expect((await ctx.store.settings()).integrations.jira.readComments).toBe(true);
  });
});
