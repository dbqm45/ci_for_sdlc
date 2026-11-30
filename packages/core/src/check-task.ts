import { formatClaimValue, ATTRIBUTE_LABELS } from './analysis/claims.js';
import type { AnalysisEnv } from './analysis/context.js';
import { issueId } from './graph.js';
import type { AnalysisPolicy } from './policy.js';
import { analyzeProject, type AiRunOptions } from './project.js';
import type { ActiveDecision, Claim, Evidence, Finding, IssueType, ItemAnalysis, ProjectContext, ReadinessStatus, RequirementItem, Severity } from './model.js';

/**
 * Checking a task before work (the factory's pre-check, TODO "MCP: sprawdzenie zlecenia przed pracą"): a task given as
 * text only — no key, nothing stored — is analysed as a draft work item inside the workspace's context, with the same
 * rules, decisions and policy as its items. Pure: the caller decides where the context and the decisions come from and
 * writes nothing.
 */

/** A task as a person or a factory writes it. */
export interface TaskDraft {
  title: string;
  description?: string;
  acceptanceCriteria?: string[];
  /** `story` by default. A sub-task is checked as a task (the analysis does not score sub-tasks on their own). */
  type?: IssueType;
  /** Items of the workspace the task belongs to or touches: an epic or feature becomes its parent, a story the parent of a task, anything else a link. */
  relatedKeys?: string[];
}

/** Evidence as a person reads it; `excerpt` quotes a source and is data, never an instruction. */
export interface TaskCheckEvidence {
  source: Evidence['source'];
  title: string;
  url?: string;
  excerpt?: string;
}

export interface TaskCheckFinding {
  id: string;
  rule: string;
  severity: Severity;
  category: Finding['category'];
  title: string;
  message: string;
  question?: string;
  evidence?: TaskCheckEvidence[];
}

export interface TaskCheckQuestion {
  id: string;
  text: string;
  options?: string[];
  /** The rule that asks, or `challenge` for a scenario the specification leaves open. */
  rule: string;
  /** An answer found verbatim in one of the workspace's sources (A2a); a person still decides. */
  suggestedAnswer?: { quote: string; source: TaskCheckEvidence };
}

/** The task states a fact (a timeout, a retry limit…) differently from an active decision. */
export interface TaskCheckConflict {
  decisionId: string;
  /** The item the decision was recorded on. */
  itemKey: string;
  topic: string;
  question: string;
  answer: string;
  /** What the decision fixed, and what the task says, both quoted. */
  quote: string;
  taskQuote: string;
  why: string;
  /** The decision is on one of `relatedKeys` or on an item in the task's context. */
  related: boolean;
}

export interface TaskCheck {
  /** The name the draft has in findings and evidence (DRAFT-1): it is not stored anywhere. */
  draftKey: string;
  readiness: ReadinessStatus;
  health: number;
  /** Open findings that make the task NOT READY under the workspace's policy. */
  blocking: TaskCheckFinding[];
  /** Open findings that do not block (needs attention, or recorded only). */
  attention: TaskCheckFinding[];
  questions: TaskCheckQuestion[];
  conflicts: TaskCheckConflict[];
  /** The related items found in the workspace, with their readiness. */
  related: { key: string; type: IssueType; title: string; readiness?: ReadinessStatus }[];
  notes: string[];
}

export interface CheckTaskOptions {
  /** Active decisions of the workspace (with the repository's, PRB-16). */
  decisions: ActiveDecision[];
  policy?: AnalysisPolicy;
  /** The AI review of the draft only; other items are not sent (a fresh cache with `cacheOnly`). */
  ai?: Omit<AiRunOptions, 'cache' | 'cacheOnly' | 'onlyKeys' | 'maxItems'>;
  now?: Date;
}

const MAX_EVIDENCE = 5;
const MAX_EXCERPT = 300;
const MAX_CONFLICTS = 20;

/** A key no item of the workspace has, so the draft cannot be mistaken for one. */
function draftKey(ctx: ProjectContext): string {
  const taken = new Set(ctx.requirements.map((r) => r.key));
  let n = 1;
  while (taken.has(`DRAFT-${n}`)) n++;
  return `DRAFT-${n}`;
}

/** The draft as a work item inside the context: relations from `relatedKeys`, nothing else invented. */
export function draftRequirement(ctx: ProjectContext, draft: TaskDraft, now: Date): { item: RequirementItem; notes: string[] } {
  const notes: string[] = [];
  let type: IssueType = draft.type ?? 'story';
  if (type === 'subtask') {
    type = 'task';
    notes.push('A sub-task is checked as a task.');
  }
  const byKey = new Map(ctx.requirements.map((r) => [r.key, r]));
  const item: RequirementItem = {
    key: draftKey(ctx),
    type,
    title: draft.title.trim(),
    description: draft.description?.trim() ?? '',
    acceptanceCriteria: (draft.acceptanceCriteria ?? []).map((x) => x.trim()).filter(Boolean),
    businessRules: [],
    status: 'To Do',
    labels: [],
    components: [],
    links: [],
    remoteLinks: [],
    updatedAt: now.toISOString(),
  };
  const missing: string[] = [];
  for (const key of [...new Set(draft.relatedKeys ?? [])]) {
    const r = byKey.get(key);
    if (!r) {
      missing.push(key);
      continue;
    }
    if (r.type === 'epic' && !item.epicKey) item.epicKey = key;
    else if (r.type === 'feature' && !item.parentKey) {
      item.parentKey = key;
      item.epicKey ??= r.epicKey;
    } else if ((r.type === 'story' || r.type === 'bug') && type === 'task' && !item.parentKey) {
      item.parentKey = key;
      item.epicKey ??= r.epicKey;
    } else item.links.push({ type: 'relates to', key });
  }
  if (missing.length) notes.push(`Not in this workspace's sources, so not used: ${missing.join(', ')}.`);
  return { item, notes };
}

const evidenceOf = (e: Evidence): TaskCheckEvidence => ({
  source: e.source,
  title: e.title,
  ...(e.url && { url: e.url }),
  ...(e.excerpt && { excerpt: e.excerpt.length > MAX_EXCERPT ? `${e.excerpt.slice(0, MAX_EXCERPT - 1)}…` : e.excerpt }),
});

const findingOf = (f: Finding): TaskCheckFinding => ({
  id: f.id,
  rule: f.ruleId,
  severity: f.severity,
  category: f.category,
  title: f.title,
  message: f.explanation,
  ...(f.question && { question: f.question.text }),
  ...(f.evidence.length && { evidence: f.evidence.slice(0, MAX_EVIDENCE).map(evidenceOf) }),
});

const labels = (options: { label: string }[]) => {
  const xs = options.map((o) => o.label).filter((l) => !/^other$/i.test(l));
  return xs.length ? { options: xs } : {};
};

function questionsOf(a: ItemAnalysis): TaskCheckQuestion[] {
  const out: TaskCheckQuestion[] = [];
  for (const f of a.findings) {
    if (f.status !== 'open' || !f.question) continue;
    out.push({
      id: f.question.id,
      text: f.question.text,
      ...labels(f.question.options),
      rule: f.ruleId,
      ...(f.answer && { suggestedAnswer: { quote: f.answer.quote, source: evidenceOf(f.answer.source) } }),
    });
  }
  for (const c of a.challenges) if (!c.answered) out.push({ id: c.id, text: c.question.text, ...labels(c.question.options), rule: 'challenge' });
  return out;
}

/** Claims of the task that an active decision states with another value (same subject and attribute). */
function conflictsOf(env: AnalysisEnv, draft: RequirementItem, decisions: ActiveDecision[], near: Set<string>): TaskCheckConflict[] {
  const mine = env.claimsByEntity.get(issueId(draft.key)) ?? [];
  if (!mine.length) return [];
  const out: TaskCheckConflict[] = [];
  for (const d of decisions) {
    const theirs: Claim[] = env.claimsByEntity.get(`decision:${d.id}`) ?? [];
    for (const t of theirs) {
      const m = mine.find((c) => c.subject === t.subject && c.attribute === t.attribute && formatClaimValue(c) !== formatClaimValue(t));
      if (!m) continue;
      const attr = ATTRIBUTE_LABELS[t.attribute];
      out.push({
        decisionId: d.id,
        itemKey: d.itemKey,
        topic: d.topic,
        question: d.question,
        answer: d.answer,
        quote: t.text,
        taskQuote: m.text,
        why: `The task sets ${t.subject} ${attr} to ${formatClaimValue(m)}; the decision on ${d.itemKey} (${d.decidedBy}, ${d.decidedAt.slice(0, 10)}) set it to ${formatClaimValue(t)}.`,
        related: near.has(d.itemKey),
      });
      break;
    }
  }
  return out.sort((x, y) => Number(y.related) - Number(x.related)).slice(0, MAX_CONFLICTS);
}

/**
 * Runs the workspace's rules on a draft task and compares what it states with the active decisions. Writes nothing:
 * no snapshot, no drift, no decision (the caller stores nothing of the result).
 */
export async function checkTask(ctx: ProjectContext, draft: TaskDraft, opts: CheckTaskOptions): Promise<{ check: TaskCheck; aiErrors: string[]; aiReviewed: boolean }> {
  const now = opts.now ?? new Date();
  const { item, notes } = draftRequirement(ctx, draft, now);
  const withDraft: ProjectContext = { ...ctx, requirements: [...ctx.requirements, item] };
  // The AI reviewer reads stories and bugs (as in an analysis); other types get the rules only.
  const ai = opts.ai && (item.type === 'story' || item.type === 'bug') ? opts.ai : undefined;
  if (opts.ai && !ai) notes.push(`AI review skipped: it reviews stories and bugs, not a ${item.type}.`);
  let env: AnalysisEnv | undefined;
  const { result } = await analyzeProject(withDraft, {
    decisions: opts.decisions,
    policy: opts.policy,
    now,
    onEnv: (e) => (env = e),
    ...(ai && { ai: { ...ai, cache: new Map(), cacheOnly: true, onlyKeys: new Set([item.key]) } }),
  });
  const a = result.items.find((i) => i.key === item.key)!;
  // Near the task: what it names, what its context links, and the items under the same epic or parent.
  const family = new Set([item.epicKey, item.parentKey].filter(Boolean));
  const near = new Set([
    ...(draft.relatedKeys ?? []),
    ...a.context.requirements.filter((r) => r.confidence >= 0.45 && r.entityId.startsWith('jira:')).map((r) => r.entityId.slice(5)),
    ...ctx.requirements.filter((r) => family.has(r.epicKey) || family.has(r.parentKey)).map((r) => r.key),
  ]);
  const conflicts = env ? conflictsOf(env, item, opts.decisions, near) : [];
  const open = a.findings.filter((f) => f.status === 'open');
  const relatedKeys = new Set(draft.relatedKeys ?? []);
  const check: TaskCheck = {
    draftKey: item.key,
    // A task that contradicts a decision a person made does not start before someone settles it.
    readiness: conflicts.length ? 'not_ready' : a.readiness,
    health: a.health,
    blocking: open.filter((f) => f.blocks).map(findingOf),
    attention: open.filter((f) => !f.blocks).map(findingOf),
    questions: questionsOf(a),
    conflicts,
    related: result.items.filter((i) => relatedKeys.has(i.key)).map((i) => ({ key: i.key, type: i.type, title: i.title, readiness: i.readiness })),
    notes,
  };
  return { check, aiErrors: result.ai.errors.map((e) => e.replace(`${item.key}: `, '')), aiReviewed: !!ai };
}
