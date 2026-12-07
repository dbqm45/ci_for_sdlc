import type { QuestionGroup } from '@ci/core';
import type { Engine } from './engine.js';
import { httpError, type Principal } from './http.js';
import type { Store } from './store.js';

/** R3 (docs/REFINEMENT-PLAN.md): what a person does with a proposed or merged group of questions. */
export type GroupAction = 'merge' | 'reject' | 'split' | 'undo';

/**
 * Merge or decline a proposal shown on the item (its id from `groupProposals`), or split a question off a merged group
 * or undo it. 404 for an unknown proposal or group, 409 for a group no longer merged, 400 for a split without a member.
 * A group left with one question by a split is undone. Every change is audited and the item analysed again.
 */
export async function changeQuestionGroup(
  store: Store,
  engine: Engine,
  itemKey: string,
  groupId: string,
  input: { action: GroupAction; findingId?: string },
  audit: { actor: string; via?: Principal },
) {
  const at = new Date().toISOString();
  const { action } = input;
  let summary: string;
  if (action === 'merge' || action === 'reject') {
    const result = engine.state.result ?? (await engine.analyze('initial'));
    const item = result.items.find((i) => i.key === itemKey);
    const p = item?.groupProposals?.find((x) => x.id === groupId);
    if (!p) throw httpError(404, `No proposed group ${groupId} on ${itemKey}`);
    const group: QuestionGroup = {
      id: p.id,
      itemKey,
      members: p.members.map((m) => m.findingId),
      primary: p.primary,
      reason: p.reason,
      state: action === 'merge' ? 'merged' : 'rejected',
      by: audit.actor,
      at,
    };
    await store.updateQuestionGroups((all) => [...all.filter((g) => g.id !== group.id), group]);
    summary = `${itemKey}: ${action === 'merge' ? 'merged' : 'declined as not the same'} ${group.members.length} questions (${group.id}): ${group.members.join(', ')}`;
  } else {
    let found: QuestionGroup | undefined;
    let error: Error | undefined;
    await store.updateQuestionGroups((all) =>
      all.map((g) => {
        if (g.id !== groupId || g.itemKey !== itemKey) return g;
        if (g.state !== 'merged') {
          error = httpError(409, `Group ${groupId} is not merged`);
          return g;
        }
        if (action === 'undo') return (found = { ...g, state: 'undone', changedBy: audit.actor, changedAt: at });
        if (!input.findingId || !g.members.includes(input.findingId)) {
          error = httpError(400, `Group ${groupId} has no question ${input.findingId ?? '(none given)'}`);
          return g;
        }
        const members = g.members.filter((m) => m !== input.findingId);
        const split = [...(g.split ?? []), { findingId: input.findingId, by: audit.actor, at }];
        found = { ...g, members, split, ...(members.length < 2 && { state: 'undone' as const }), ...(g.primary === input.findingId && { primary: members[0]! }), changedBy: audit.actor, changedAt: at };
        return found;
      }),
    );
    if (error) throw error;
    if (!found) throw httpError(404, `No question group ${groupId} on ${itemKey}`);
    summary = action === 'undo' ? `${itemKey}: undid the merge of questions (${groupId})` : `${itemKey}: split ${input.findingId} off the merged questions (${groupId})`;
  }
  await store.audit({ at, kind: 'question', ...audit, summary });
  const next = await engine.analyze(`question group ${action} on ${itemKey}`);
  const item = next.items.find((i) => i.key === itemKey);
  return { item, group: (await store.questionGroups()).find((g) => g.id === groupId) };
}

