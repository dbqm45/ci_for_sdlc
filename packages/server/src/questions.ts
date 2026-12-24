import { randomBytes } from 'node:crypto';
import { redactPersonalData, rephraseProblem, type HumanQuestion, type QuestionRephrase } from '@ci/core';
import { BUDGET_PREFIX } from './ai-budget.js';
import type { Engine } from './engine.js';
import { httpError, type Principal } from './http.js';
import { atLeast, type Role } from './roles.js';
import { WORKSPACE_ID_PATTERN } from './schemas.js';
import type { Store } from './store.js';

export interface QuestionInput {
  text: string;
  link?: string;
  author: string;
  authorId?: string;
  via?: HumanQuestion['via'];
}

/**
 * R1: one question on a work item, from the page (POST /items/:key/questions) or a chat app (POST /api/webhooks/channels).
 * 404 for an unknown item, 400 for an empty text or a link that is not http(s). A chat event seen before returns its
 * question again (`duplicate`), so a retried delivery never adds a second one.
 */
export async function addQuestion(store: Store, engine: Engine, itemKey: string, input: QuestionInput, audit: { actor: string; via?: Principal }) {
  const known = engine.state.result ?? (await engine.analyze('initial'));
  if (!known.items.some((i) => i.key === itemKey)) throw httpError(404, `No work item ${itemKey}`);
  const text = input.text.trim();
  if (!text) throw httpError(400, 'A question needs its text');
  const link = input.link?.trim();
  if (link && !/^https?:\/\/\S+$/i.test(link)) throw httpError(400, 'The link must be an http(s) address');
  if (input.via) {
    const seen = (await store.humanQuestions()).find((q) => q.via?.platform === input.via!.platform && q.via.event === input.via!.event);
    if (seen) return { question: seen, item: known.items.find((i) => i.key === seen.itemKey), duplicate: true };
  }
  const question: HumanQuestion = {
    id: `hq-${randomBytes(6).toString('hex')}`,
    itemKey,
    text,
    ...(link && { link }),
    author: input.author.trim().slice(0, 80) || 'anonymous',
    ...(input.authorId && { authorId: input.authorId }),
    askedAt: new Date().toISOString(),
    accepted: false,
    ...(input.via && { via: input.via }),
  };
  await store.updateHumanQuestions((all) => [...all, question]);
  const from = input.via ? ` from ${input.via.platform}` : '';
  await store.audit({ at: question.askedAt, kind: 'question', ...audit, summary: `${itemKey}: question asked${from} (${question.id})` });
  const next = await engine.analyze(`question on ${itemKey}`);
  return { question, item: next.items.find((i) => i.key === itemKey), duplicate: false };
}

/**
 * R2: the workspace's AI suggests a clearer wording of a person's question; the author accepts, edits or rejects it.
 * Runs after the question is stored, never holding the answer to the person who asked. Nothing is suggested without
 * an AI provider, when the workspace sends nothing to a model (`never`), when the question already has a suggestion or
 * a wording, or when the suggestion adds a number, key, link or address the person did not write (`rephraseProblem`).
 * The text goes through the workspace's redaction and size limit, like every source.
 */
export async function suggestWording(store: Store, engine: Engine, questionId: string): Promise<QuestionRephrase | undefined> {
  const settings = await store.settings();
  const { analyzer } = await engine.aiAnalyzer(settings);
  if (!analyzer?.rephrase) return undefined;
  const q = (await store.humanQuestions()).find((x) => x.id === questionId);
  if (!q || q.rephrase || q.wording !== undefined) return undefined;
  const item = engine.state.result?.items.find((i) => i.key === q.itemKey);
  const redacted = settings.security.redactPersonalData ? redactPersonalData(q.text) : q.text;
  const text = redacted.slice(0, settings.security.maxCharsPerSource);
  const by = `${analyzer.provider}/${analyzer.model}`;
  const at = new Date().toISOString();
  const note = (summary: string, details?: unknown) =>
    settings.security.auditAiDecisions ? store.audit({ at, kind: 'ai_call', actor: by, summary, ...(details !== undefined && { details }) }) : Promise.resolve();
  let out;
  try {
    out = await analyzer.rephrase({ itemKey: q.itemKey, itemTitle: item?.title ?? '', text });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    // A call the monthly limit refused never reached the model: nothing to audit.
    if (!msg.startsWith(BUDGET_PREFIX)) await note(`AI wording suggestion for ${q.itemKey} (${q.id}) failed: ${msg.slice(0, 300)}`);
    return undefined;
  }
  const problem = out.unchanged ? 'unchanged' : rephraseProblem(q.text, out.question);
  await note(problem ? `AI wording for ${q.itemKey} (${q.id}) not shown: ${problem}` : `AI suggested a wording for ${q.itemKey} (${q.id})`, out.usage && { usage: out.usage });
  if (problem) return undefined;
  const rephrase: QuestionRephrase = { suggested: out.question.replace(/\s+/g, ' ').trim(), by, at };
  let stored = false;
  await store.updateHumanQuestions((all) =>
    all.map((x) => {
      // The author may have changed nothing meanwhile only if the question is still without a suggestion and wording.
      if (x.id !== q.id || x.rephrase || x.wording !== undefined) return x;
      stored = true;
      return { ...x, rephrase };
    }),
  );
  if (!stored) return undefined;
  await engine.analyze(`wording suggested on ${q.itemKey}`);
  return rephrase;
}

export type WordingAction = 'accept' | 'edit' | 'reject';

/**
 * R2: who decides how a question is worded. With accounts: the person who asked (by name, as it was recorded) or an
 * Admin standing in for the Product Owner. Without accounts the team shares one token, as for every answer.
 */
export function mayDecideWording(account: { name: string; role: Role } | undefined | null, author: string): boolean {
  return !account || account.name === author || atLeast(account.role, 'admin');
}

/**
 * R2: the author (or an Admin, for the Product Owner) takes the suggested wording, edits it or keeps their own. The
 * person's text stays as written; the team sees the wording from now on. 404 for an unknown question, 409 when no
 * suggestion waits, 400 for an empty edit, 403 for someone else than the author or an Admin (checked by the caller,
 * `mayDecide`).
 */
export async function decideWording(
  store: Store,
  engine: Engine,
  itemKey: string,
  id: string,
  input: { action: WordingAction; text?: string; mayDecide: (q: HumanQuestion) => boolean },
  audit: { actor: string; via?: Principal },
) {
  const q = (await store.humanQuestions()).find((x) => x.id === id && x.itemKey === itemKey);
  if (!q) throw httpError(404, `No question ${id} on ${itemKey}`);
  if (!input.mayDecide(q)) throw httpError(403, `Only ${q.author}, who asked, or an Admin decides how the question is worded`);
  if (!q.rephrase || q.rephrase.outcome) throw httpError(409, `Question ${id} has no suggested wording waiting`);
  const edited = input.text?.replace(/\s+/g, ' ').trim();
  if (input.action === 'edit' && !edited) throw httpError(400, 'An edited wording needs its text');
  const at = new Date().toISOString();
  const outcome = input.action === 'accept' ? 'accepted' : input.action === 'edit' ? 'edited' : 'rejected';
  const wording = input.action === 'accept' ? q.rephrase.suggested : input.action === 'edit' ? edited! : undefined;
  let found: HumanQuestion | undefined;
  await store.updateHumanQuestions((all) =>
    all.map((x) => {
      if (x.id !== q.id || !x.rephrase || x.rephrase.outcome) return x;
      found = { ...x, ...(wording !== undefined && wording !== x.text && { wording }), rephrase: { ...x.rephrase, outcome, decidedBy: audit.actor, decidedAt: at } };
      return found;
    }),
  );
  if (!found) throw httpError(409, `Question ${id} has no suggested wording waiting`);
  await store.audit({ at, kind: 'question', ...audit, summary: `${itemKey}: suggested wording of question ${id} ${outcome}` });
  const next = await engine.analyze(`wording ${outcome} on ${itemKey}`);
  return { question: found, item: next.items.find((i) => i.key === itemKey) };
}

/** Settings of the DI Channels link (step 16): the shared signing secret and the public address for links back. */
export interface ChannelsOptions {
  /** Shared with di-channels; defaults to CI_CHANNELS_SIGNING_SECRET. Without it POST /api/webhooks/channels is 404. */
  secret?: string;
}

const SLACK_USER = /^[UW][A-Z0-9]{2,20}$/;
const EVENT_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const KEY = /^[A-Z][A-Z0-9_]*-\d+$/;
const WORKSPACE = new RegExp(WORKSPACE_ID_PATTERN);
const ORGANIZATION = /^[a-z0-9-]{1,63}$/;
/** A person's `sub` in the suite identity service (a Keycloak user id). */
const SUITE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface ChannelQuestion {
  id: string;
  platform: 'slack';
  /** The suite alias of the organization (step 6); without it, the installation's first organization. */
  organization?: string;
  workspace?: string;
  item: string;
  text: string;
  link?: string;
  /** `suite_id`: the person in the suite identity service, when di-channels matched the Slack user (by e-mail). */
  author: { name: string; user: string; suite_id?: string };
}

/** The body di-channels sends (docs/CHANNELS.md), or why it is not one. Never echoes what was sent. */
export function parseChannelQuestion(body: unknown): ChannelQuestion | string {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'The body must be a JSON object';
  const b = body as Record<string, unknown>;
  const str = (v: unknown, max: number) => typeof v === 'string' && v.length <= max;
  if (!str(b.id, 128) || !EVENT_ID.test(b.id as string)) return 'id: 1–128 letters, digits, ".", "_", ":" or "-"';
  if (b.platform !== 'slack') return 'platform: only "slack" is supported';
  if (b.organization !== undefined && (!str(b.organization, 63) || !ORGANIZATION.test(b.organization as string))) return 'organization: a suite organization alias';
  if (b.workspace !== undefined && (!str(b.workspace, 40) || !WORKSPACE.test(b.workspace as string))) return 'workspace: not a workspace id';
  if (!str(b.item, 64) || !KEY.test(b.item as string)) return 'item: a work item key such as PAY-123';
  if (!str(b.text, 2000) || !(b.text as string).trim()) return 'text: 1–2000 characters';
  if (b.link !== undefined && !str(b.link, 500)) return 'link: at most 500 characters';
  const a = b.author as Record<string, unknown> | undefined;
  if (!a || typeof a !== 'object' || !str(a.name, 80) || !(a.name as string).trim() || !str(a.user, 24) || !SLACK_USER.test(a.user as string))
    return 'author: { name, user } with the Slack user id';
  if (a.suite_id !== undefined && (typeof a.suite_id !== 'string' || !SUITE_ID.test(a.suite_id))) return 'author.suite_id: a suite identity id (UUID)';
  const extraAuthor = Object.keys(a).filter((k) => !['name', 'user', 'suite_id'].includes(k));
  if (extraAuthor.length) return `Unknown author fields: ${extraAuthor.slice(0, 5).join(', ')}`;
  const extra = Object.keys(b).filter((k) => !['id', 'platform', 'organization', 'workspace', 'item', 'text', 'link', 'author'].includes(k));
  if (extra.length) return `Unknown fields: ${extra.slice(0, 5).join(', ')}`;
  return {
    id: b.id as string,
    platform: 'slack',
    ...(b.organization !== undefined && { organization: b.organization as string }),
    ...(b.workspace !== undefined && { workspace: b.workspace as string }),
    item: b.item as string,
    text: b.text as string,
    ...(b.link !== undefined && { link: b.link as string }),
    author: { name: (a.name as string).trim(), user: a.user as string, ...(a.suite_id !== undefined && { suite_id: a.suite_id as string }) },
  };
}
