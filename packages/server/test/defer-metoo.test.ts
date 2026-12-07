import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { requiredRole } from '../src/roles.js';

// R4 (docs/REFINEMENT-PLAN.md): defer a question until a return date; say "this is my question too".

let ctx: Awaited<ReturnType<typeof buildApp>>;
const dir = mkdtempSync(join(tmpdir(), 'ci-r4-'));
beforeAll(async () => {
  ctx = await buildApp({ dataDir: dir });
});
afterAll(async () => {
  await ctx.app.close();
  rmSync(dir, { recursive: true, force: true });
});

const json = async (method: 'GET' | 'POST', url: string, payload?: unknown) => {
  const res = await ctx.app.inject({ method, url, payload: payload as any });
  return { status: res.statusCode, body: res.json() };
};
type F = { id: string; status: string; origin: string; question?: { id: string; text: string; topic: string }; deferred?: { until: string; returned: boolean }; alsoAsked?: string[] };
type Item = { key: string; findings: F[] };

/** Open engine questions across the demo, one per test. */
let next = 0;
const openQuestion = async () => {
  const items = (await json('GET', '/api/analysis')).body.items as Item[];
  const all = items.flatMap((i) => i.findings.filter((f) => f.status === 'open' && f.question && f.origin === 'rule').map((f) => ({ key: i.key, f })));
  return all[next++]!;
};
const finding = async (key: string, id: string) => ((await json('GET', `/api/items/${key}`)).body.item as Item).findings.find((f) => f.id === id)!;
const tomorrowPlus = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

describe('deferring a question (R4)', () => {
  it('DFR-01: a deferral with a return date puts the question off; without one it is refused', async () => {
    const { key, f } = await openQuestion();
    const base = { questionId: f.question!.id, findingId: f.id, itemKey: key, topic: f.question!.topic, question: f.question!.text, answer: 'Waiting for legal', by: 'Ann', effect: 'defer' };
    expect((await json('POST', '/api/decisions', base)).status).toBe(400);
    expect((await json('POST', '/api/decisions', { ...base, revisitOn: '2026-1-1' })).status).toBe(422);
    const until = tomorrowPlus(7);
    const ok = await json('POST', '/api/decisions', { ...base, revisitOn: until });
    expect(ok.status).toBe(200);
    expect(ok.body.decision).toMatchObject({ effect: 'defer', revisitOn: until });
    expect(await finding(key, f.id)).toMatchObject({ status: 'deferred', deferred: { until, returned: false } });
    const audit = (await json('GET', '/api/audit')).body as { summary: string }[];
    expect(audit.some((e) => e.summary.includes(`(defer until ${until})`))).toBe(true);
  });
});

describe('"this is my question too" (R4)', () => {
  it('MTO-01: people say it once each, take it back, and the asker cannot', async () => {
    const { key, f } = await openQuestion();
    const url = `/api/items/${key}/findings/${encodeURIComponent(f.id)}/me-too`;
    expect((await json('POST', url, { mine: true, by: 'Ann' })).status).toBe(200);
    expect((await json('POST', url, { mine: true, by: 'Ann' })).status).toBe(200);
    expect((await json('POST', url, { mine: true, by: 'Piotr' })).body.item.findings.find((x: F) => x.id === f.id).alsoAsked).toEqual(['Ann', 'Piotr']);
    expect((await json('POST', url, { mine: false, by: 'Ann' })).status).toBe(200);
    expect((await finding(key, f.id)).alsoAsked).toEqual(['Piotr']);

    const asked = await json('POST', `/api/items/${key}/questions`, { text: 'Does this work offline?', by: 'Ola' });
    const own = (asked.body.item as Item).findings.find((x) => x.origin === 'human' && x.question?.text === 'Does this work offline?')!;
    expect((await json('POST', `/api/items/${key}/findings/${encodeURIComponent(own.id)}/me-too`, { mine: true, by: 'Ola' })).status).toBe(409);
    expect((await json('POST', `/api/items/${key}/findings/nope/me-too`, { mine: true, by: 'Ann' })).status).toBe(404);
  });

  it('MTO-02: the workspace-scoped route works in that workspace; any member may say so', async () => {
    const { key, f } = await openQuestion();
    const res = await json('POST', `/api/w/default/items/${key}/findings/${encodeURIComponent(f.id)}/me-too`, { mine: true, by: 'Zoe' });
    expect(res.status).toBe(200);
    expect(requiredRole('POST', `/api/items/${key}/findings/x/me-too`)).toBe('member');
  });
});
