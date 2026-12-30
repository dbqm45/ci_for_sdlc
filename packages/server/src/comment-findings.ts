import {
  checkCommentFindings,
  commentsDigest,
  errorMessage,
  prepareComments,
  type CommentFindingProposal,
  type FindingRejection,
  type ProjectContext,
  type RawComment,
  type SemanticAnalyzer,
  type Settings,
} from '@ci/core';
import { BUDGET_PREFIX } from './ai-budget.js';
import type { Store } from './store.js';

/**
 * AN12, step 3b (pdi docs/plan-an12-ustalenia-z-komentarzy.md): the findings DI Definition reads in a story's Jira
 * comments. Only the findings are kept (decision 6): the quote, the comment's number, the author's display name and
 * the day, never the comments themselves. A person with the Member role (the suite's `editor`) accepts or strikes each
 * proposal (decision 3); only accepted ones leave the workspace (step 5). The model reads a story's comments only when
 * the filtered comments changed (decision 7), within the workspace's AI limit.
 */

export type CommentFindingStatus = 'proposed' | 'accepted' | 'struck';

export interface StoredCommentFinding extends CommentFindingProposal {
  status: CommentFindingStatus;
  proposedAt: string;
  /** Who accepted or struck it and when; a person, never an agent or a token. */
  decidedBy?: { name: string; id?: string };
  decidedAt?: string;
}

export interface StoryCommentFindings {
  /** The issue's `updated` when its comments were last read; an unchanged issue is not read again. */
  issueUpdated?: string;
  /** The digest of the filtered comments the model last read; unchanged comments are never sent again. */
  digest?: string;
  readAt?: string;
  /** What the filter dropped and what the check refused at the last reading; counts only. */
  dropped?: Record<string, number>;
  rejected?: Partial<Record<FindingRejection, number>>;
  /** The last reading failed (Jira or the model); it is tried again at the next analysis. */
  error?: string;
  findings: StoredCommentFinding[];
}

export type CommentFindingsState = Record<string, StoryCommentFindings>;

/** Work items whose comments are read: the leaf items people approve. */
const READ_TYPES = new Set(['story', 'bug']);
/** The most stories read in one pass; the rest wait for the next analysis. */
export const MAX_STORIES_PER_PASS = 40;
/** Struck proposals remembered per story, so the same quote is not proposed again. */
const MAX_STRUCK = 100;

export interface RefreshDeps {
  store: Store;
  settings: Settings;
  context: Pick<ProjectContext, 'requirements'>;
  analyzer?: SemanticAnalyzer;
  /** The issue's comments, oldest first (Jira, read only). */
  readComments: (key: string) => Promise<RawComment[]>;
  now?: () => string;
}

export interface RefreshOutcome {
  read: number;
  modelCalls: number;
  skipped?: 'off' | 'no_model';
  errors: number;
}

/** Whether this workspace reads its stories' comments: Jira on and the Admin's switch on. */
export const readsComments = (settings: Settings) => settings.mode !== 'demo' && settings.integrations.jira.enabled && settings.integrations.jira.readComments === true;

/**
 * New proposals beside what people decided: an accepted or struck finding stays as it is; a proposal nobody decided
 * is replaced by the new reading (gone when the model no longer finds it); a struck one is never proposed again.
 */
export function mergeFindings(previous: StoredCommentFinding[], fresh: CommentFindingProposal[], now: string): StoredCommentFinding[] {
  const before = new Map(previous.map((f) => [f.id, f]));
  const decided = previous.filter((f) => f.status !== 'proposed');
  const struck = decided.filter((f) => f.status === 'struck').slice(-MAX_STRUCK);
  const kept = [...decided.filter((f) => f.status === 'accepted'), ...struck];
  const known = new Set(kept.map((f) => f.id));
  const proposed = fresh.filter((p) => !known.has(p.id)).map((p): StoredCommentFinding => ({ ...p, status: 'proposed', proposedAt: before.get(p.id)?.proposedAt ?? now }));
  return [...kept, ...proposed];
}

/**
 * One pass over the workspace's stories. A story is read when its issue changed since the last reading; the model is
 * asked only when its filtered comments differ from what it last read. Failures are kept per story and retried.
 */
export async function refreshCommentFindings(deps: RefreshDeps): Promise<RefreshOutcome> {
  const { store, settings, context, analyzer } = deps;
  const now = deps.now ?? (() => new Date().toISOString());
  const outcome: RefreshOutcome = { read: 0, modelCalls: 0, errors: 0 };
  if (!readsComments(settings)) return { ...outcome, skipped: 'off' };
  if (!analyzer?.extractCommentFindings) return { ...outcome, skipped: 'no_model' };
  const state = await store.commentFindings();
  const due = context.requirements.filter((r) => READ_TYPES.has(r.type) && state[r.key]?.issueUpdated !== r.updatedAt).slice(0, MAX_STORIES_PER_PASS);
  for (const r of due) {
    outcome.read++;
    const prev = state[r.key];
    let next: StoryCommentFindings;
    try {
      const { kept, dropped } = prepareComments(await deps.readComments(r.key));
      const digest = commentsDigest(kept);
      if (prev?.digest === digest) {
        next = { ...prev, issueUpdated: r.updatedAt, readAt: now(), dropped };
        delete next.error;
      } else if (!kept.length) {
        next = { issueUpdated: r.updatedAt, digest, readAt: now(), dropped, findings: mergeFindings(prev?.findings ?? [], [], now()) };
      } else {
        outcome.modelCalls++;
        const out = await analyzer.extractCommentFindings({ itemKey: r.key, itemTitle: r.title, comments: kept });
        const { proposals, rejected } = checkCommentFindings(r.key, kept, out.findings);
        next = { issueUpdated: r.updatedAt, digest, readAt: now(), dropped, rejected, findings: mergeFindings(prev?.findings ?? [], proposals, now()) };
        await auditCall(store, settings, analyzer, `AI read the comments of ${r.key}: ${proposals.length} findings proposed${count(rejected) ? `, ${count(rejected)} refused by the quote check` : ''}`, out.usage && { usage: out.usage });
      }
    } catch (e) {
      outcome.errors++;
      const msg = errorMessage(e).slice(0, 300);
      // A call the monthly limit refused never reached the model: no audit entry, and the story waits for the next pass.
      if (!msg.startsWith(BUDGET_PREFIX)) await auditCall(store, settings, analyzer, `Reading the comments of ${r.key} failed: ${msg}`);
      next = { ...(prev ?? { findings: [] }), error: msg };
      delete next.issueUpdated;
    }
    await store.updateCommentFindings((all) => {
      // A person may have decided meanwhile: their decisions win over this pass, and a decision they took back is a
      // proposal again.
      const current = all[r.key]?.findings ?? [];
      const decided = current.filter((f) => f.status !== 'proposed');
      const ids = new Set(decided.map((f) => f.id));
      const undone = current.filter((f) => f.status === 'proposed' && next.findings.some((n) => n.id === f.id && n.status !== 'proposed'));
      const proposed = next.findings.filter((f) => f.status === 'proposed' && !ids.has(f.id));
      all[r.key] = { ...next, findings: dedupe([...decided, ...undone, ...proposed]) };
    });
  }
  return outcome;
}

const dedupe = (list: StoredCommentFinding[]) => {
  const seen = new Set<string>();
  return list.filter((f) => !seen.has(f.id) && (seen.add(f.id), true));
};

const count = (r: Partial<Record<string, number>>) => Object.values(r).reduce<number>((a, b) => a + (b ?? 0), 0);

function auditCall(store: Store, settings: Settings, analyzer: SemanticAnalyzer, summary: string, details?: unknown) {
  if (!settings.security.auditAiDecisions) return Promise.resolve();
  return store.audit({ at: new Date().toISOString(), kind: 'ai_call', actor: `${analyzer.provider}/${analyzer.model}`, summary, ...(details !== undefined && { details }) });
}

export type CommentFindingAction = 'accept' | 'strike' | 'undo';

export class CommentFindingError extends Error {
  constructor(readonly statusCode: 404 | 409, message: string) {
    super(message);
  }
}

/**
 * A person accepts or strikes a proposal, or takes their decision back (it is a proposal again). 404 for an unknown
 * story or finding, 409 when it is already in that state. The change goes to the audit log by the caller.
 */
export async function decideCommentFinding(store: Store, itemKey: string, id: string, action: CommentFindingAction, by: { name: string; id?: string }, at = new Date().toISOString()): Promise<StoredCommentFinding> {
  let found: StoredCommentFinding | undefined;
  let conflict: string | undefined;
  await store.updateCommentFindings((all) => {
    const story = all[itemKey];
    const f = story?.findings.find((x) => x.id === id);
    if (!story || !f) return;
    const target: CommentFindingStatus = action === 'accept' ? 'accepted' : action === 'strike' ? 'struck' : 'proposed';
    if (f.status === target) {
      conflict = `Finding ${id} on ${itemKey} is already ${target}${f.decidedBy ? ` (${f.decidedBy.name})` : ''}`;
      return;
    }
    if (action !== 'undo' && f.status !== 'proposed') {
      conflict = `Finding ${id} on ${itemKey} was already ${f.status} by ${f.decidedBy?.name ?? 'someone'}`;
      return;
    }
    const { decidedBy: _b, decidedAt: _a, ...rest } = f;
    found = action === 'undo' ? { ...rest, status: 'proposed' } : { ...rest, status: target, decidedBy: by, decidedAt: at };
    story.findings = story.findings.map((x) => (x.id === id ? found! : x));
  });
  if (conflict) throw new CommentFindingError(409, conflict);
  if (!found) throw new CommentFindingError(404, `No finding ${id} on ${itemKey}`);
  return found;
}

/** A story's findings as the story screen shows them: what waits for a person first, then what was decided. */
export function commentFindingsView(story: StoryCommentFindings | undefined) {
  if (!story) return undefined;
  const order: Record<CommentFindingStatus, number> = { proposed: 0, accepted: 1, struck: 2 };
  return {
    readAt: story.readAt,
    ...(story.error && { error: story.error }),
    findings: [...story.findings].sort((a, b) => order[a.status] - order[b.status]),
  };
}

/** The accepted findings in the contract's shape (di-contract 0.46.0 `story.schema.json` `findings[]`). */
export function acceptedFindings(story: StoryCommentFindings | undefined) {
  return (story?.findings ?? [])
    .filter((f) => f.status === 'accepted' && f.decidedBy && f.decidedAt)
    .map((f) => ({ kind: f.kind, text: f.text, source: f.source, accepted_by: f.decidedBy!, accepted_at: f.decidedAt!.replace(/\.\d{3}Z$/, 'Z') }));
}
