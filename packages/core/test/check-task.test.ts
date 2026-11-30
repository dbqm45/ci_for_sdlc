import { describe, expect, it } from 'vitest';
import { checkTask, demoProject, draftRequirement, type ActiveDecision } from '../src/index.js';

// The pre-check of a task given as text (check-task.ts): a draft in the workspace's context, nothing kept.

const now = new Date('2026-11-30T10:00:00.000Z');

describe('the draft', () => {
  it('CT-01: related keys place it: an epic is its epic, a story the parent of a task, others are links; unknown keys are named', () => {
    const ctx = demoProject();
    const { item, notes } = draftRequirement(ctx, { title: ' Retry ', type: 'task', relatedKeys: ['PAY-110', 'PAY-125', 'CHK-201', 'NOPE-1', 'PAY-110'] }, now);
    expect(item).toMatchObject({ key: 'DRAFT-1', type: 'task', title: 'Retry', description: '', acceptanceCriteria: [], epicKey: 'PAY-110', parentKey: 'PAY-125', links: [{ type: 'relates to', key: 'CHK-201' }] });
    expect(notes).toEqual(["Not in this workspace's sources, so not used: NOPE-1."]);
  });

  it('CT-02: a sub-task is checked as a task; a key already taken is skipped', () => {
    const ctx = demoProject();
    ctx.requirements.push({ ...ctx.requirements[0]!, key: 'DRAFT-1' });
    const { item, notes } = draftRequirement(ctx, { title: 'T', type: 'subtask' }, now);
    expect(item).toMatchObject({ key: 'DRAFT-2', type: 'task' });
    expect(notes).toEqual(['A sub-task is checked as a task.']);
  });
});

describe('the check', () => {
  it('CT-03: leaves the context as it was and answers for the draft only', async () => {
    const ctx = demoProject();
    const before = JSON.stringify(ctx);
    const { check, aiReviewed } = await checkTask(ctx, { title: 'Add payment retry', description: 'When the payment fails, retry it.' }, { decisions: [], now });
    expect(JSON.stringify(ctx)).toBe(before);
    expect(aiReviewed).toBe(false);
    expect(check).toMatchObject({ draftKey: 'DRAFT-1', readiness: 'not_ready', conflicts: [], related: [], notes: [] });
    expect(check.blocking.every((f) => f.id.endsWith(':DRAFT-1') || f.id.includes(':DRAFT-1:'))).toBe(true);
  });

  it('CT-04: a stated value that differs from an active decision is a conflict, with both quotes', async () => {
    const decision: ActiveDecision = {
      id: 'dec-1',
      questionId: 'q:ERR-001:PAY-125',
      findingId: 'ERR-001:PAY-125',
      itemKey: 'PAY-125',
      topic: 'retry behavior',
      question: 'What should happen if retry fails?',
      answer: 'Up to 3 retry attempts',
      decidedBy: 'Anna',
      decidedAt: '2026-11-01T00:00:00.000Z',
      effect: 'resolve',
      version: 1,
      status: 'active',
    };
    const { check } = await checkTask(demoProject(), { title: 'Retry', description: 'The payment is retried up to 5 times.', relatedKeys: ['PAY-125'] }, { decisions: [decision], now });
    expect(check.readiness).toBe('not_ready');
    expect(check.conflicts).toEqual([
      expect.objectContaining({ decisionId: 'dec-1', itemKey: 'PAY-125', answer: 'Up to 3 retry attempts', taskQuote: 'The payment is retried up to 5 times.', related: true, why: 'The task sets payment retry limit to 5; the decision on PAY-125 (Anna, 2026-11-01) set it to 3.' }),
    ]);
  });
});
