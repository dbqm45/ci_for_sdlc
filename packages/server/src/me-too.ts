import type { Engine } from './engine.js';
import { httpError, type Principal } from './http.js';
import type { Store } from './store.js';

/**
 * R4 (docs/REFINEMENT-PLAN.md): a person says an open question on an item is theirs too, or takes that back. One entry
 * per person and question; the count is shown, nothing is ranked by it. 404 for an unknown or closed question (or one
 * merged into another: say it on the group's question), 409 for the person who asked it. Audited.
 */
export async function setMeToo(store: Store, engine: Engine, itemKey: string, findingId: string, mine: boolean, audit: { actor: string; via?: Principal }) {
  const result = engine.state.result ?? (await engine.analyze('initial'));
  const f = result.items.find((i) => i.key === itemKey)?.findings.find((x) => x.id === findingId);
  if (!f?.question || f.status !== 'open' || f.mergedInto) throw httpError(404, `No open question ${findingId} on ${itemKey}`);
  if (f.human?.author === audit.actor) throw httpError(409, 'You asked this question yourself');
  const at = new Date().toISOString();
  let changed = false;
  await store.updateMeToo((all) => {
    const has = all.some((m) => m.itemKey === itemKey && m.findingId === findingId && m.by === audit.actor);
    if (mine === has) return all;
    changed = true;
    return mine ? [...all, { itemKey, findingId, by: audit.actor, at }] : all.filter((m) => !(m.itemKey === itemKey && m.findingId === findingId && m.by === audit.actor));
  });
  if (!changed) return { item: result.items.find((i) => i.key === itemKey) };
  await store.audit({ at, kind: 'question', ...audit, summary: `${itemKey}: ${mine ? 'said' : 'no longer says'} "${f.question.text.slice(0, 200)}" is their question too (${findingId})` });
  const next = await engine.analyze(`me too on ${itemKey}`);
  return { item: next.items.find((i) => i.key === itemKey) };
}
