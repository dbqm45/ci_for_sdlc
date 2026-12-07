import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { requiredRole } from '../src/roles.js';

// R3 (docs/REFINEMENT-PLAN.md): questions of one item that ask the same thing are proposed as a group; a person merges
// or declines the proposal, splits a question off or undoes the merge. Every change is audited.

let ctx: Awaited<ReturnType<typeof buildApp>>;
const dir = mkdtempSync(join(tmpdir(), 'ci-groups-'));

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
type F = { id: string; status: string; mergedInto?: string; group?: { id: string; members: { findingId: string; author?: string }[] } };
type Item = { key: string; type: string; readiness: string; findings: F[]; groupProposals?: { id: string; primary: string; members: { findingId: string }[] }[] };

/** A ready story of its own per test (the demo has several), with two people asking the same thing on it. */
let used = 0;
const twoAlike = async (prefix: string) => {
  const stories = (await json('GET', '/api/analysis')).body.items.filter((i: Item) => i.type === 'story' && !i.groupProposals && !i.findings.some((f) => f.group));
  const key = stories[used++ % stories.length].key as string;
  await json('POST', `/api/items/${key}/questions`, { text: `${prefix}: what happens when the voucher expires during checkout?`, by: 'Ola' });
  const second = await json('POST', `/api/items/${key}/questions`, { text: `${prefix}: voucher expires during checkout - then what?`, by: 'Piotr' });
  const item = second.body.item as Item;
  expect(item.groupProposals).toHaveLength(1);
  return { key, proposal: item.groupProposals![0]! };
};
const item = async (key: string) => (await json('GET', `/api/items/${key}`)).body.item as Item;
const summaries = async () => ((await json('GET', '/api/audit')).body as { summary: string }[]).map((e) => e.summary);

describe('groups of questions (R3)', () => {
  it('QGR-01: merging a proposal hides the other questions behind the primary, which lists them with their authors', async () => {
    const { key, proposal } = await twoAlike('a');
    const res = await json('POST', `/api/items/${key}/question-groups/${proposal.id}`, { action: 'merge', by: 'Ann' });
    expect(res.status).toBe(200);
    expect(res.body.group).toMatchObject({ id: proposal.id, state: 'merged', by: 'Ann' });
    const it = await item(key);
    const primary = it.findings.find((f) => f.id === proposal.primary)!;
    expect(primary.group!.members.map((m) => m.author).sort()).toEqual(['Ola', 'Piotr']);
    expect(it.findings.filter((f) => f.mergedInto === proposal.primary)).toHaveLength(1);
    expect(it.groupProposals).toBeUndefined();
    expect(await summaries()).toContainEqual(expect.stringMatching(new RegExp(`${key}: merged 2 questions \\(${proposal.id}\\)`)));
  });

  it('QGR-02: declining a proposal keeps the questions apart and it is not proposed again', async () => {
    const { key, proposal } = await twoAlike('b');
    expect((await json('POST', `/api/items/${key}/question-groups/${proposal.id}`, { action: 'reject' })).status).toBe(200);
    const it = await item(key);
    expect(it.groupProposals).toBeUndefined();
    expect(it.findings.some((f) => f.mergedInto)).toBe(false);
  });

  it('QGR-03: splitting the last other question off undoes the group; undo of a group no longer merged is a 409', async () => {
    const { key, proposal } = await twoAlike('c');
    await json('POST', `/api/items/${key}/question-groups/${proposal.id}`, { action: 'merge' });
    const other = proposal.members.map((m) => m.findingId).find((id) => id !== proposal.primary)!;
    const split = await json('POST', `/api/items/${key}/question-groups/${proposal.id}`, { action: 'split', findingId: other });
    expect(split.status).toBe(200);
    expect(split.body.group).toMatchObject({ state: 'undone', split: [{ findingId: other }] });
    const it = await item(key);
    expect(it.findings.some((f) => f.mergedInto || f.group)).toBe(false);
    expect(it.groupProposals).toBeUndefined();
    expect((await json('POST', `/api/items/${key}/question-groups/${proposal.id}`, { action: 'undo' })).status).toBe(409);
  });

  it('QGR-04: undo takes a merge apart; unknown proposals, groups and members are refused', async () => {
    const { key, proposal } = await twoAlike('d');
    expect((await json('POST', `/api/items/${key}/question-groups/qg-000000000000`, { action: 'merge' })).status).toBe(404);
    expect((await json('POST', `/api/items/${key}/question-groups/${proposal.id}`, { action: 'undo' })).status).toBe(404);
    await json('POST', `/api/items/${key}/question-groups/${proposal.id}`, { action: 'merge' });
    expect((await json('POST', `/api/items/${key}/question-groups/${proposal.id}`, { action: 'split' })).status).toBe(400);
    expect((await json('POST', `/api/items/${key}/question-groups/${proposal.id}`, { action: 'split', findingId: 'nope' })).status).toBe(400);
    expect((await json('POST', `/api/items/${key}/question-groups/${proposal.id}`, { action: 'undo' })).status).toBe(200);
    expect((await item(key)).findings.some((f) => f.mergedInto)).toBe(false);
    expect((await json('POST', `/api/items/${key}/question-groups/bad`, { action: 'merge' })).status).toBe(422);
  });

  it('QGR-05: the workspace-scoped route works in that workspace; any member may change a group', async () => {
    const { key, proposal } = await twoAlike('e');
    const res = await json('POST', `/api/w/default/items/${key}/question-groups/${proposal.id}`, { action: 'merge' });
    expect(res.status).toBe(200);
    expect(requiredRole('POST', `/api/items/${key}/question-groups/${proposal.id}`)).toBe('member');
  });
});
