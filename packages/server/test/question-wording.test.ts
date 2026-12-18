import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { HUMAN_QUESTION_RULE, type RephraseInput, type RephraseOutput, type SemanticAnalyzer } from '@ci/core';
import { buildApp } from '../src/app.js';
import { mayDecideWording } from '../src/questions.js';
import { requiredRole } from '../src/roles.js';

// R2 (docs/REFINEMENT-PLAN.md): after a question is asked, the AI suggests a clearer wording in the background; the
// author accepts, edits or rejects it. The person's own text is kept for good.

let ctx: Awaited<ReturnType<typeof buildApp>>;
const dir = mkdtempSync(join(tmpdir(), 'ci-wording-'));
const calls: RephraseInput[] = [];
let reply: (input: RephraseInput) => Promise<RephraseOutput>;

const analyzer: SemanticAnalyzer = {
  provider: 'fake',
  model: 'rephraser',
  analyze: async () => ({ findings: [], challenges: [] }),
  rephrase: async (input) => {
    calls.push(input);
    return reply(input);
  },
};

beforeAll(async () => {
  ctx = await buildApp({ dataDir: dir });
  vi.spyOn(ctx.engine, 'aiAnalyzer').mockImplementation(async () => ({ analyzer, prices: {}, source: 'own' as const }));
});
afterAll(async () => {
  await ctx.app.close();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  calls.length = 0;
  reply = async () => ({ question: 'What happens when the card expires during the retry?', unchanged: false, usage: { inputTokens: 40, outputTokens: 12, cacheReadTokens: 0, cacheWriteTokens: 0 } });
});

const json = async (method: 'GET' | 'POST', url: string, payload?: unknown) => {
  const res = await ctx.app.inject({ method, url, payload: payload as any });
  return { status: res.statusCode, body: res.json() };
};
const readyStory = async (): Promise<string> => (await json('GET', '/api/analysis')).body.items.find((i: { type: string; readiness: string }) => i.type === 'story' && i.readiness === 'ready').key;
const ask = async (text: string) => {
  const key = await readyStory();
  const asked = await json('POST', `/api/items/${key}/questions`, { text, by: 'Ola' });
  expect(asked.status).toBe(200);
  await ctx.settle();
  return { key, id: asked.body.question.id as string };
};
const findingOf = async (key: string, id: string) =>
  (await json('GET', `/api/items/${key}`)).body.item.findings.find((f: { id: string; ruleId: string }) => f.ruleId === HUMAN_QUESTION_RULE && f.id.endsWith(`:${id}`));

describe('suggested wording of a question (R2)', () => {
  it('WRD-01: the suggestion arrives after the answer to the person, beside their own text', async () => {
    const { key, id } = await ask('card expires during retry - what then, write to ola@example.com');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ itemKey: key, text: 'card expires during retry - what then, write to [email]' });
    const f = await findingOf(key, id);
    expect(f.question.text).toBe('card expires during retry - what then, write to ola@example.com');
    expect(f.human.suggestion).toBe('What happens when the card expires during the retry?');
    const audit = (await json('GET', '/api/audit')).body;
    const entries = Array.isArray(audit) ? audit : audit.entries;
    expect(entries.some((e: { kind: string; summary: string }) => e.kind === 'ai_call' && e.summary === `AI suggested a wording for ${key} (${id})`)).toBe(true);
  });

  it('WRD-02: accepting makes it the question; the original stays; deciding twice is refused', async () => {
    const { key, id } = await ask('card expires during retry - what then');
    const ok = await json('POST', `/api/items/${key}/questions/${id}/wording`, { action: 'accept', by: 'Ola' });
    expect(ok.status).toBe(200);
    expect(ok.body.question).toMatchObject({ text: 'card expires during retry - what then', wording: 'What happens when the card expires during the retry?', rephrase: { outcome: 'accepted', decidedBy: 'Ola', by: 'fake/rephraser' } });
    const f = ok.body.item.findings.find((x: { id: string }) => x.id.endsWith(`:${id}`));
    expect(f.question.text).toBe('What happens when the card expires during the retry?');
    expect(f.human).toMatchObject({ original: 'card expires during retry - what then' });
    expect((await json('POST', `/api/items/${key}/questions/${id}/wording`, { action: 'reject' })).status).toBe(409);
  });

  it('WRD-03: an edit becomes the wording; an empty edit is refused', async () => {
    const { key, id } = await ask('refund partial??');
    expect((await json('POST', `/api/items/${key}/questions/${id}/wording`, { action: 'edit', text: '  ' })).status).toBe(400);
    const ok = await json('POST', `/api/items/${key}/questions/${id}/wording`, { action: 'edit', text: 'Is a partial refund allowed?' });
    expect(ok.body.question).toMatchObject({ wording: 'Is a partial refund allowed?', rephrase: { outcome: 'edited' } });
  });

  it('WRD-04: rejecting keeps the person’s words as the question', async () => {
    const { key, id } = await ask('which currency on the receipt');
    const ok = await json('POST', `/api/items/${key}/questions/${id}/wording`, { action: 'reject' });
    expect(ok.body.question.wording).toBeUndefined();
    const f = ok.body.item.findings.find((x: { id: string }) => x.id.endsWith(`:${id}`));
    expect(f.question.text).toBe('which currency on the receipt');
    expect(f.human.suggestion).toBeUndefined();
  });

  it('WRD-05: no suggestion when the AI adds a fact, keeps the text, or fails; the question is asked anyway', async () => {
    reply = async () => ({ question: 'What happens after 3 retries?', unchanged: false });
    const added = await ask('what after retries');
    expect((await findingOf(added.key, added.id)).human.suggestion).toBeUndefined();
    reply = async (i) => ({ question: i.text, unchanged: true });
    const same = await ask('What is the retry limit?');
    expect((await findingOf(same.key, same.id)).human.suggestion).toBeUndefined();
    reply = async () => {
      throw new Error('upstream down');
    };
    const failed = await ask('who is notified');
    expect((await findingOf(failed.key, failed.id)).human.suggestion).toBeUndefined();
    expect((await json('POST', `/api/items/${failed.key}/questions/${failed.id}/wording`, { action: 'accept' })).status).toBe(409);
    const audit = (await json('GET', '/api/audit')).body;
    const entries = Array.isArray(audit) ? audit : audit.entries;
    expect(entries.some((e: { summary: string }) => e.summary === `AI wording for ${added.key} (${added.id}) not shown: adds "3"`)).toBe(true);
    expect(entries.some((e: { summary: string }) => e.summary === `AI wording suggestion for ${failed.key} (${failed.id}) failed: upstream down`)).toBe(true);
  });

  it('WRD-06: without an AI that rephrases nothing is sent and nothing is suggested', async () => {
    vi.mocked(ctx.engine.aiAnalyzer).mockImplementation(async () => ({ prices: {}, source: 'own' as const }));
    const { key, id } = await ask('what about refunds');
    vi.mocked(ctx.engine.aiAnalyzer).mockImplementation(async () => ({ analyzer, prices: {}, source: 'own' as const }));
    expect(calls).toHaveLength(0);
    expect((await findingOf(key, id)).human.suggestion).toBeUndefined();
  });

  it('WRD-07: refuses an unknown question and a bad action', async () => {
    const key = await readyStory();
    expect((await json('POST', `/api/items/${key}/questions/hq-000000000000/wording`, { action: 'accept' })).status).toBe(404);
    expect((await json('POST', `/api/items/${key}/questions/hq-000000000000/wording`, { action: 'approve' })).status).toBe(422);
  });

  it('WRD-09: the workspace-scoped route decides in that workspace', async () => {
    const { key, id } = await ask('refund to another card');
    const ok = await json('POST', `/api/w/default/items/${key}/questions/${id}/wording`, { action: 'accept' });
    expect(ok.status).toBe(200);
    expect(ok.body.question.rephrase.outcome).toBe('accepted');
  });

  it('WRD-08: members may decide on the server; with accounts only the author or an Admin', () => {
    expect(requiredRole('POST', '/api/items/PAY-1/questions/hq-0123456789ab/wording')).toBe('member');
    expect(mayDecideWording(undefined, 'Ola')).toBe(true);
    expect(mayDecideWording({ name: 'Ola', role: 'member' }, 'Ola')).toBe(true);
    expect(mayDecideWording({ name: 'Piotr', role: 'member' }, 'Ola')).toBe(false);
    expect(mayDecideWording({ name: 'Ann', role: 'admin' }, 'Ola')).toBe(true);
  });
});
