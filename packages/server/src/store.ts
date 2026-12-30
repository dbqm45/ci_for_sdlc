import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { DEFAULT_POLICY, errorMessage, normalizeDecision, summarizeAiCalls, type AiCallRecord, type AiUsageRow, type Approval, type AutoCloseEvent, type HumanQuestion, type QuestionGroup, type MeToo, type Decision, type StoredDecision, type DriftEvent, type IssueType, type PdiEvent, type ProjectContext, type SemanticOutput, type Settings, type Snapshot, type SuiteDecisionCache } from '@ci/core';
import { FileBackend, type Backend } from './backend.js';
import type { CommentFindingsState } from './comment-findings.js';
import type { Principal } from './http.js';
import { pruneToSchema, settingsBody } from './schemas.js';

export type { Settings };

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Top-level shape checks for state files; deeper fields are normalized by their readers. */
type Shape<T> = (v: unknown) => v is T;
const anyJson: Shape<unknown> = (_v): _v is unknown => true;
const listOf = <T>(): Shape<T[]> => (v): v is T[] => Array.isArray(v);
const recordOf = <T>(): Shape<Record<string, T>> => (v): v is Record<string, T> => isRecord(v);
const recordOrNull = <T extends object>(): Shape<T | null> => (v): v is T | null => v === null || isRecord(v);

interface EncEnvelope {
  __enc: number;
  iv: string;
  tag: string;
  data: string;
}
const isEncrypted = (v: unknown): v is { __enc: unknown } => isRecord(v) && '__enc' in v && !!v.__enc;
const isEncEnvelope = (v: unknown): v is EncEnvelope =>
  isRecord(v) && typeof v.__enc === 'number' && typeof v.iv === 'string' && typeof v.tag === 'string' && typeof v.data === 'string';

/** Shown in Settings (P1); unmapped Jira types still fall back to the core defaults and then to story. */
export const DEFAULT_JIRA_ISSUE_TYPES: Record<string, IssueType> = { Epic: 'epic', Feature: 'feature', Story: 'story' };

export interface PdiState {
  sent: Record<string, string>;
  seen: string[];
  /** The last request for approval sent per change (gate.requested). */
  requested?: Record<string, { at: string; by: string; event: string }>;
}
const pdiStateShape: Shape<PdiState> = (v): v is PdiState => isRecord(v);
const suiteCacheShape: Shape<SuiteDecisionCache> = (v): v is SuiteDecisionCache => isRecord(v) && Array.isArray(v.decisions);
/** A workspace other than `default` (F5, docs/WORKSPACES-F5-PLAN.md), listed in the default data directory. */
export interface WorkspaceInfo {
  id: string;
  name: string;
  createdAt: string;
  /** The organization it belongs to (accounts mode); none = the first organization. */
  orgId?: string;
}
export interface PdiOutboxEntry {
  event: PdiEvent;
  attempts: number;
  nextAt: string;
  lastError?: string;
  /** A2b: pdi refused the event (400) for this reason; it stays here and is not retried. */
  failed?: string;
  /** F5: the workspace whose decision this is; `default` when absent. */
  workspace?: string;
  /** A2b: the local decision that gets the DEC pdi answers. */
  decisionId?: string;
  /** A2b: a reopen waits until this decision has its DEC, then supersedes it. */
  reopensDecisionId?: string;
  /** D5: a withdrawal waits until pdi has this decision (its DEC); pdi supersedes it by the origin. */
  afterDecisionId?: string;
  /** A2b: the step in the proposal log that gets the DEC. */
  logRef?: { proposalId: string; outcome: string; at: string };
}

export const DEFAULT_SETTINGS: Settings = {
  mode: 'demo',
  project: { key: 'CHK', name: 'Checkout', claimPack: 'general' },
  integrations: {
    jira: { enabled: false, baseUrl: '', email: '', projectKey: '' },
    confluence: { enabled: false, baseUrl: '', email: '', spaceKeys: [] },
    figma: { enabled: false, fileKeys: [] },
    code: { enabled: false, reconstructionPath: '' },
    tests: { enabled: false, reportsPath: '' },
    openapi: { enabled: false, specPath: '' },
  },
  ai: { provider: 'none', model: '', effort: 'high', temperature: 0.2, runOn: 'on_demand' },
  security: {
    organizationManagedAi: true,
    redactPersonalData: true,
    maxCharsPerSource: 6000,
    localCacheOnly: true,
    encryptStoredContext: false,
    auditAiDecisions: true,
    recordEvidenceSources: true,
  },
  schedule: { mode: 'on_demand', intervalMinutes: 30, onJiraChange: true, onConfluenceChange: true, onFigmaChange: true },
  policy: DEFAULT_POLICY,
};

export interface AuditEntry {
  at: string;
  kind: 'ai_call' | 'decision' | 'decision_removed' | 'decision_withdrawn' | 'approval' | 'approval_removed' | 'analysis' | 'settings' | 'webhook' | 'demo_change' | 'connection' | 'pdi' | 'auto_close' | 'workspace' | 'member' | 'access' | 'question' | 'question_accepted' | 'comment_finding';
  /** A display name; `via` is how the change was authorized (admin token or a loopback client). */
  actor: string;
  via?: Principal;
  summary: string;
  details?: unknown;
  /** The operator's work for the installation (other organizations, beta applications): shown to operators only. */
  installation?: true;
}

export interface HistoryPoint {
  at: string;
  healthy: number;
  needsAttention: number;
  critical: number;
  readiness: number;
  specificationHealth: number;
  decisionDebt: number;
}

/** A state file exists but cannot be read, parsed or decrypted. */
export class StoreReadError extends Error {
  readonly statusCode = 500;
  constructor(readonly file: string, cause: string) {
    super(`Cannot read ${file}: ${cause}. The file was left untouched; fix it (or CI_ENCRYPTION_KEY) and retry.`);
    this.name = 'StoreReadError';
  }
}

/**
 * File-based persistence (local-first). Sensitive state (context snapshot,
 * decisions, AI cache) can be encrypted at rest with AES-256-GCM using
 * CI_ENCRYPTION_KEY.
 *
 * Fail-closed: a missing file yields the default value, but a file that exists
 * and cannot be read, parsed or decrypted throws StoreReadError instead of
 * being treated as empty (which would let the next write erase it). Only the
 * AI cache, which can always be rebuilt, falls back silently.
 *
 * Writes are serialized through one queue, and read-modify-write goes through
 * the update* methods so concurrent requests cannot overwrite each other.
 */
export class Store {
  private queue: Promise<unknown> = Promise.resolve();

  private readonly backend: Backend;
  /**
   * Encryption at rest regardless of the workspace's setting: the hosted service (accounts mode) turns it on for every
   * workspace (docs/TRUST.md). Needs CI_ENCRYPTION_KEY.
   */
  alwaysEncrypt = false;

  /** A directory of JSON files, or any backend (Postgres, F5). */
  constructor(target: string | Backend) {
    this.backend = typeof target === 'string' ? new FileBackend(target) : target;
  }

  async init() {
    await this.backend.init();
    await this.migrateSettings();
  }

  /** Rewrites settings.json from an older version without unknown or invalid fields (e.g. old secrets). */
  private async migrateSettings() {
    if ((await this.backend.read('settings.json').catch(() => undefined)) === undefined) return;
    const raw = await this.readJson('settings.json', {}, anyJson);
    const pruned = pruneToSchema(raw, settingsBody) ?? {};
    const removed = removedPaths(raw, pruned);
    if (!removed.length) return;
    await this.write('settings.json', pruned);
    // Paths only: a removed field may hold an old secret.
    await this.audit({ at: new Date().toISOString(), kind: 'settings', actor: 'system', summary: 'Settings from an older version cleaned up on start', details: { removed } });
  }

  private key(): Buffer | undefined {
    const k = process.env.CI_ENCRYPTION_KEY;
    return k ? createHash('sha256').update(k).digest() : undefined;
  }

  /** Runs `fn` after every previously queued write has finished. */
  private serialized<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async readJson<T>(name: string, fallback: T, shape: Shape<T>): Promise<T> {
    let value: unknown;
    try {
      const stored = await this.backend.read(name);
      if (stored === undefined) return fallback;
      value = this.decrypt(stored);
    } catch (e) {
      throw new StoreReadError(name, errorMessage(e));
    }
    if (!shape(value)) throw new StoreReadError(name, 'unexpected content');
    return value;
  }

  private decrypt(parsed: unknown): unknown {
    if (!isEncrypted(parsed)) return parsed;
    if (!isEncEnvelope(parsed)) throw new Error('not a valid encrypted file');
    const key = this.key();
    if (!key) throw new Error('the file is encrypted but CI_ENCRYPTION_KEY is not set');
    const d = createDecipheriv('aes-256-gcm', key, Buffer.from(parsed.iv, 'base64'));
    d.setAuthTag(Buffer.from(parsed.tag, 'base64'));
    return JSON.parse(Buffer.concat([d.update(Buffer.from(parsed.data, 'base64')), d.final()]).toString('utf8'));
  }

  private async writeJson(name: string, value: unknown, encrypt = false) {
    if (!encrypt) return this.backend.write(name, value);
    const key = this.key();
    if (!key) throw new Error(`Refusing to write ${name} unencrypted: encryption at rest is on but CI_ENCRYPTION_KEY is not set`);
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', key, iv);
    const data = Buffer.concat([c.update(JSON.stringify(value, null, 2), 'utf8'), c.final()]);
    await this.backend.write(name, { __enc: 1, iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') });
  }

  private write(name: string, value: unknown, encrypt = false) {
    return this.serialized(() => this.writeJson(name, value, encrypt));
  }

  /** Read-modify-write under the write queue; `fn` may mutate and/or return the new value. */
  private update<T>(name: string, fallback: T, shape: Shape<T>, fn: (current: T) => T | void, encrypted: boolean) {
    return this.serialized(async () => {
      const current = await this.readJson(name, fallback, shape);
      const result = fn(current);
      const next = result === undefined ? current : result;
      await this.writeJson(name, next, encrypted && (await this.encrypt));
      return next;
    });
  }

  async settings(): Promise<Settings> {
    const s = (pruneToSchema(await this.readJson('settings.json', {}, anyJson), settingsBody) ?? {}) as Partial<Settings>;
    const merged = deepMerge(structuredClone(DEFAULT_SETTINGS), s) as Settings;
    // Kept out of DEFAULT_SETTINGS so a saved mapping replaces it instead of being merged with it.
    merged.integrations.jira.issueTypeMap ??= { ...DEFAULT_JIRA_ISSUE_TYPES };
    return merged;
  }
  saveSettings(s: Settings) {
    return this.write('settings.json', s);
  }

  private get encrypt() {
    return this.alwaysEncrypt ? Promise.resolve(true) : this.settings().then((s) => s.security.encryptStoredContext);
  }

  /** One log entry sealed like a document, when encryption at rest is on. */
  private seal(entry: unknown): unknown {
    const key = this.key();
    if (!key) throw new Error('Refusing to write a log entry unencrypted: encryption at rest is on but CI_ENCRYPTION_KEY is not set');
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', key, iv);
    const data = Buffer.concat([c.update(JSON.stringify(entry), 'utf8'), c.final()]);
    return { __enc: 1, iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') };
  }

  /** Whether stored context is encrypted at rest for this workspace (its setting, or the service's rule). */
  encrypted(): Promise<boolean> {
    return this.encrypt;
  }

  /** All decision versions, including superseded and withdrawn ones. */
  async decisions() {
    return (await this.readJson('decisions.json', [], listOf<StoredDecision>())).map(normalizeDecision);
  }
  updateDecisions(fn: (all: Decision[]) => Decision[] | void) {
    return this.update('decisions.json', [], listOf<StoredDecision>(), (all) => {
      const list = all.map(normalizeDecision);
      return fn(list) ?? list;
    }, true);
  }
  approvals() {
    return this.readJson('approvals.json', [], listOf<Approval>());
  }
  updateApprovals(fn: (all: Approval[]) => Approval[] | void) {
    return this.update('approvals.json', [], listOf<Approval>(), fn, true);
  }
  /** R1: questions people asked on work items (sealed like decisions when encryption at rest is on). */
  humanQuestions() {
    return this.readJson('questions.json', [], listOf<HumanQuestion>());
  }
  updateHumanQuestions(fn: (all: HumanQuestion[]) => HumanQuestion[] | void) {
    return this.update('questions.json', [], listOf<HumanQuestion>(), fn, true);
  }
  /** R3: question groups people merged, declined or took apart (sealed like the questions). */
  questionGroups() {
    return this.readJson('question-groups.json', [], listOf<QuestionGroup>());
  }
  updateQuestionGroups(fn: (all: QuestionGroup[]) => QuestionGroup[] | void) {
    return this.update('question-groups.json', [], listOf<QuestionGroup>(), fn, true);
  }
  /** R4: who said an open question is theirs too. */
  meToo() {
    return this.readJson('me-too.json', [], listOf<MeToo>());
  }
  updateMeToo(fn: (all: MeToo[]) => MeToo[] | void) {
    return this.update('me-too.json', [], listOf<MeToo>(), fn, true);
  }
  snapshot() {
    return this.readJson('snapshot.json', null, recordOrNull<Snapshot>());
  }
  async saveSnapshot(s: Snapshot) {
    return this.write('snapshot.json', s, await this.encrypt);
  }
  demoContext() {
    return this.readJson('demo-context.json', null, recordOrNull<ProjectContext>());
  }
  saveDemoContext(c: ProjectContext | null) {
    return this.write('demo-context.json', c);
  }
  updateDemoContext(fn: (c: ProjectContext | null) => ProjectContext | null | void) {
    return this.update('demo-context.json', null, recordOrNull<ProjectContext>(), fn, false);
  }
  async aiCache(): Promise<Map<string, SemanticOutput>> {
    try {
      return new Map(Object.entries(await this.readJson('ai-cache.json', {}, recordOf<SemanticOutput>())));
    } catch (e) {
      // A cache can always be rebuilt; losing it only costs extra AI calls.
      console.warn(`[store] ${errorMessage(e)} Starting with an empty AI cache.`);
      return new Map();
    }
  }
  async saveAiCache(m: Map<string, SemanticOutput>) {
    return this.write('ai-cache.json', Object.fromEntries([...m].slice(-2000)), await this.encrypt);
  }
  /** OAuth connections (refresh tokens): always encrypted with CI_ENCRYPTION_KEY, whatever the at-rest setting says. */
  connections() {
    return this.readJson('connections.json', {}, recordOf<unknown>());
  }
  updateConnections(fn: (all: Record<string, unknown>) => Record<string, unknown> | void) {
    return this.serialized(async () => {
      const current = await this.readJson('connections.json', {}, recordOf<unknown>());
      const next = fn(current) ?? current;
      await this.writeJson('connections.json', next, true);
      return next;
    });
  }
  driftLog() {
    return this.readJson('drift.json', [], listOf<DriftEvent>());
  }
  appendDriftLog(events: DriftEvent[]) {
    return this.update('drift.json', [], listOf<DriftEvent>(), (d) => [...d, ...events].slice(-1000), true);
  }
  history() {
    return this.readJson('history.json', [], listOf<HistoryPoint>());
  }
  appendHistory(point: HistoryPoint) {
    return this.update('history.json', [], listOf<HistoryPoint>(), (h) => [...h, point].slice(-200), false);
  }

  /** pdi link (F4): readiness last sent per change and the ids of gate.decided events already handled. */
  pdiState() {
    return this.readJson('pdi-state.json', { sent: {}, seen: [] }, pdiStateShape);
  }
  updatePdiState(fn: (s: PdiState) => PdiState | void) {
    return this.update('pdi-state.json', { sent: {}, seen: [] }, pdiStateShape, fn, false);
  }
  /** F5: the workspaces besides `default`; only the default data directory holds this list. */
  workspaces() {
    return this.readJson('workspaces.json', [], listOf<WorkspaceInfo>());
  }
  updateWorkspaces(fn: (all: WorkspaceInfo[]) => WorkspaceInfo[] | void) {
    return this.update('workspaces.json', [], listOf<WorkspaceInfo>(), fn, false);
  }
  /** A2a: the life of each answer proposal (proposed, accepted, edited, rejected, applied, reopened). */
  autoCloseLog() {
    return this.readJson('auto-close.json', [], listOf<AutoCloseEvent>());
  }
  appendAutoClose(events: AutoCloseEvent[]) {
    return this.update('auto-close.json', [], listOf<AutoCloseEvent>(), (all) => [...all, ...events].slice(-5000), true);
  }
  updateAutoCloseLog(fn: (all: AutoCloseEvent[]) => AutoCloseEvent[] | void) {
    return this.update('auto-close.json', [], listOf<AutoCloseEvent>(), fn, true);
  }
  /** D9: the read-only copy of the suite decision index from pdi (installation-wide, kept with `default`). */
  suiteDecisions() {
    return this.readJson<SuiteDecisionCache>('suite-decisions.json', { decisions: [] }, suiteCacheShape);
  }
  updateSuiteDecisions(fn: (cache: SuiteDecisionCache) => SuiteDecisionCache | void) {
    return this.update<SuiteDecisionCache>('suite-decisions.json', { decisions: [] }, suiteCacheShape, fn, true);
  }
  /** AN12: findings proposed from stories' comments and people's decisions on them (no comment text is kept). */
  commentFindings() {
    return this.readJson<CommentFindingsState>('comment-findings.json', {}, recordOf<CommentFindingsState[string]>());
  }
  updateCommentFindings(fn: (all: CommentFindingsState) => CommentFindingsState | void) {
    return this.update<CommentFindingsState>('comment-findings.json', {}, recordOf<CommentFindingsState[string]>(), fn, true);
  }
  /** Events waiting for delivery to pdi, with their retry state. */
  pdiOutbox() {
    return this.readJson('pdi-outbox.json', [], listOf<PdiOutboxEntry>());
  }
  updatePdiOutbox(fn: (all: PdiOutboxEntry[]) => PdiOutboxEntry[] | void) {
    return this.update('pdi-outbox.json', [], listOf<PdiOutboxEntry>(), fn, false);
  }

  async audit(e: AuditEntry) {
    // Audit summaries name stories and decisions: sealed one by one when encryption at rest is on.
    await this.backend.append('audit', (await this.encrypt) ? this.seal(e) : e);
  }
  /** The latest entries first; an entry that is not an audit entry is skipped. */
  async auditLog(limit = 300): Promise<AuditEntry[]> {
    const entries = await this.backend.tail('audit', limit);
    return entries.reverse().flatMap((stored) => {
      let entry: unknown;
      try {
        entry = this.decrypt(stored);
      } catch {
        return [];
      }
      return isRecord(entry) && typeof entry.at === 'string' && typeof entry.kind === 'string' ? [entry as unknown as AuditEntry] : [];
    });
  }
  /**
   * Tokens, cost and time of the audited AI calls among the last `limit` audit entries, per provider and model
   * (`actor` is `provider/model`). Calls are audited only with `security.auditAiDecisions` on.
   */
  async aiUsage(limit = 5000): Promise<AiUsageRow[]> {
    const calls = (await this.auditLog(limit)).flatMap((e): AiCallRecord[] => {
      if (e.kind !== 'ai_call') return [];
      const d = isRecord(e.details) ? e.details : {};
      const [provider = '', ...model] = e.actor.split('/');
      return [{ provider, model: model.join('/'), cached: false, error: typeof d.error === 'string' ? d.error : e.summary.includes(' failed: ') ? e.summary : undefined, latencyMs: typeof d.latencyMs === 'number' ? d.latencyMs : undefined, usage: isRecord(d.usage) ? (d.usage as unknown as AiCallRecord['usage']) : undefined, costUsd: typeof d.costUsd === 'number' ? d.costUsd : undefined }];
    });
    return summarizeAiCalls(calls);
  }
}

/** Dotted paths present in `before` but missing from `after` (a changed leaf counts as removed). */
export function removedPaths(before: unknown, after: unknown, prefix = ''): string[] {
  if (!isRecord(before)) return JSON.stringify(before) === JSON.stringify(after) ? [] : [prefix || '(root)'];
  if (!isRecord(after)) return [prefix || '(root)'];
  return Object.keys(before).flatMap((k) => {
    const path = prefix ? `${prefix}.${k}` : k;
    return Object.hasOwn(after, k) ? removedPaths(before[k], after[k], path) : [path];
  });
}

export function deepMerge<T extends object>(base: T, patch: object): T {
  const target = base as Record<string, unknown>;
  for (const [k, v] of Object.entries(patch ?? {})) {
    // JSON.parse turns "__proto__" into an own key; merging it would pollute Object.prototype.
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    const current = target[k];
    if (isRecord(v) && isRecord(current)) deepMerge(current, v);
    else if (v !== undefined) target[k] = v;
  }
  return base;
}
