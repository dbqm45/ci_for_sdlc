import { EventEmitter } from 'node:events';
import {
  AUTO_CLOSE_ACTOR,
  DEMO_SCENARIOS,
  activeDecisions,
  autoCloseDecision,
  autoCloseOf,
  recordDecision,
  analyzeProject,
  approvalBaseline,
  errorMessage,
  createSemanticAnalyzer,
  demoProject,
  fetchConfluence,
  fetchFigma,
  fetchJira,
  fetchJiraComments,
  readReconstruction,
  readRepoChanges,
  readOpenApi,
  readTestResults,
  type RepoProblem,
  type AnalysisResult,
  type Approval,
  type ContextGraph,
  type AiAuditRecord,
  type DocumentItem,
  type SecurityScan,
  type ProjectContext,
  type SemanticOutput,
  type SemanticAnalyzer,
  type AiPrices,
  type AiEffort,
  type TestCase,
} from '@ci/core';
import { BUDGET_PREFIX, budgeted, effectiveAi, type AiBudget, type AiPlatformConfig } from './ai-budget.js';
import type { ModelChoice } from './suite-model.js';
import { readsComments, refreshCommentFindings, type RefreshOutcome } from './comment-findings.js';
import { proposalEvent, recordAutoClose, type AutoCloseSink } from './auto-close.js';
import { storedFigmaToken, type AtlassianConnection } from './connections.js';
import type { Principal } from './http.js';
import type { Settings, Store } from './store.js';

export interface EngineState {
  result?: AnalysisResult;
  graph?: ContextGraph;
  context?: ProjectContext;
  running: boolean;
  lastError?: string;
  lastReason?: string;
  /** With a repository source: the change files that could not be read in the last analysis. */
  repoProblems?: RepoProblem[];
}

/** Changes read from a checkout's docs/project/changes instead of the configured sources (F2, the PR gate). */
export interface RepoSource {
  path: string;
  repoUrl?: string;
}

/**
 * The Continuous Intelligence loop: Context → Analyze → Questions → Decide →
 * Detect drift → Analyze. Runs on demand, on a schedule, or on webhooks.
 */
/**
 * PRB-16: a decision in the repository (the change's decisions.md) answers its question in place of a stored one; it
 * is reviewed with the change, so it is the one a pull request's gate and the server agree on.
 */
export function withRepoDecisions<D extends { questionId: string }>(stored: D[], context: Pick<ProjectContext, 'decisions'>): (D | NonNullable<ProjectContext['decisions']>[number])[] {
  const fromRepo = context.decisions ?? [];
  if (!fromRepo.length) return stored;
  const asked = new Set(fromRepo.map((d) => d.questionId));
  return [...stored.filter((d) => !asked.has(d.questionId)), ...fromRepo];
}

export class Engine extends EventEmitter {
  state: EngineState = { running: false };
  private queue: Promise<unknown> = Promise.resolve();
  private timer?: NodeJS.Timeout;
  private aiCache?: Map<string, SemanticOutput>;
  /** A2b: where the automat's decisions go besides the log (pdi's registry); set by buildApp. */
  autoCloseSink?: AutoCloseSink;
  /**
   * The platform's AI and this workspace's monthly limit (T4, ai-budget.ts); set by buildApp. Without it the
   * workspace's own AI settings are used as they are, without a limit.
   */
  aiPlatform?: { config?: AiPlatformConfig; budget?: AiBudget; workspace: string };
  /**
   * The organization's model from the suite (AN14, suite-model.ts); set by buildApp for the workspaces of the
   * installation's suite organization. `env` = the organization set none, so the settings above apply.
   */
  suiteModel?: (effort?: AiEffort) => Promise<ModelChoice>;
  /**
   * Whether this workspace's settings may name files on the server (code reconstruction, test reports, OpenAPI). Off
   * when people log in (accounts mode): a team's Admin must not make the server read or list its disk (T9).
   */
  allowServerFiles = true;
  /**
   * Whether this workspace may use the server's shared source and AI secrets (JIRA_API_TOKEN, CONFLUENCE_API_TOKEN,
   * FIGMA_TOKEN, the AI providers' keys). Only the default organization's workspaces may (decision 7 of
   * docs/plan-wielodostepnosc.md); set by buildApp. Another organization uses its own connections or gets a clear
   * message, never another organization's token. The platform's model (CI_AI_*) stays for everyone.
   */
  sharedSecrets: () => boolean = () => true;
  /** Work that must not hold an analysis but must finish before the server closes; set by buildApp. */
  background?: (work: Promise<unknown>) => void;
  /** AN12: the pass over the stories' comments started by the last analysis, while it runs (one at a time). */
  commentsRun?: Promise<RefreshOutcome | undefined>;

  /** `atlassian`: set in CI_CONNECT_MODE=oauth; Jira and Confluence then use its token instead of JIRA_API_TOKEN. */
  constructor(
    private store: Store,
    private atlassian?: AtlassianConnection,
    private repo?: RepoSource,
    /** Test results of `analyze --tests` (G4), attached to the context of every run. */
    private tests?: TestCase[],
    /** API operations of `analyze --openapi` (docs/OPENAPI-PLAN.md), attached to the context of every run. */
    private api?: DocumentItem[],
    /** Security scan of `analyze --sarif` (Z8c, docs/SECURITY-SCAN-PLAN.md), attached to the context of every run. */
    private security?: SecurityScan,
    /** Change targets from release.yaml and coverage/mutation reports (Z7b-1b). */
    private targets?: { byChange?: Map<string, import('@ci/core').ChangeTargets>; reports?: import('@ci/core').TargetReports },
  ) {
    super();
  }

  async loadContext(settings: Settings): Promise<ProjectContext> {
    const loaded = this.repo ? await this.loadRepo(settings, this.repo) : settings.mode === 'demo' ? ((await this.store.demoContext()) ?? demoProject()) : await this.loadSources(settings);
    // The claim vocabulary is the project's setting in every mode, the demo workspace included.
    // Test results (G4): `analyze --tests` wins over the setting; a report that cannot be read stops the analysis.
    const tests = this.tests ?? (await this.loadTests(settings));
    const ctx: ProjectContext = {
      ...loaded,
      project: { ...loaded.project, claimPack: settings.project.claimPack ?? 'general' },
      ...(tests && { tests }),
      ...(this.security && { securityScan: this.security }),
      ...(this.targets?.byChange?.size && { targetsByChange: this.targets.byChange }),
      ...(this.targets?.reports && { targetReports: this.targets.reports }),
    };
    // The API contract (OpenAPI): `analyze --openapi` wins over the setting; a file that cannot be read stops the analysis.
    const api = this.api ?? (await this.loadApi(settings)) ?? [];
    // tf's reconstruction from code is the current state of the code, next to the specification in either mode.
    const { code } = settings.integrations;
    const reconstructed = code.enabled && this.allowServerFiles ? await readReconstruction(code.reconstructionPath, { repoUrl: code.repoUrl }) : [];
    return api.length || reconstructed.length ? { ...ctx, documents: [...ctx.documents, ...reconstructed, ...api] } : ctx;
  }

  private async loadApi(settings: Settings): Promise<DocumentItem[] | undefined> {
    const o = settings.integrations.openapi;
    if (!o?.enabled || !this.allowServerFiles) return undefined;
    const { documents, problems } = await readOpenApi([o.specPath]);
    if (problems.length) throw new Error(`API contract: ${problems.map((p) => `${p.path}: ${p.message}`).join('; ')}`);
    return documents;
  }

  private async loadTests(settings: Settings): Promise<TestCase[] | undefined> {
    const t = settings.integrations.tests;
    if (!t?.enabled || !this.allowServerFiles) return undefined;
    const { tests, problems } = await readTestResults([t.reportsPath]);
    if (problems.length) throw new Error(`Test results: ${problems.map((p) => `${p.path}: ${p.message}`).join('; ')}`);
    return tests;
  }

  private async loadRepo(settings: Settings, repo: RepoSource): Promise<ProjectContext> {
    const { requirements, problems, decisions } = await readRepoChanges(repo.path, { repoUrl: repo.repoUrl });
    this.state.repoProblems = problems;
    return { project: settings.project, requirements, documents: [], frames: [], fetchedAt: new Date().toISOString(), ...(decisions.length && { decisions }) };
  }

  private async loadSources(settings: Settings): Promise<ProjectContext> {
    const { jira, confluence, figma } = settings.integrations;
    const ctx: ProjectContext = { project: settings.project, requirements: [], documents: [], frames: [], fetchedAt: new Date().toISOString() };
    const shared = this.sharedSecrets();
    const token = (name: string, source: string, own: string) => {
      if (!shared) throw new Error(`${source}: ${own} The server's shared token serves only the default organization.`);
      const v = process.env[name];
      if (!v) throw new Error(`Missing environment variable ${name}`);
      return v;
    };
    const atlassianOwn = 'this organization has no connection of its own. Connect Atlassian in Settings → Integrations (needs CI_CONNECT_MODE=oauth on the server).';
    // Read every token before the first request starts: a missing one must not leave earlier fetches rejecting unhandled.
    const oauth = this.atlassian && (jira.enabled || confluence.enabled) ? await this.atlassian.accessFor() : undefined;
    const jiraToken = jira.enabled && !oauth ? token('JIRA_API_TOKEN', 'Jira', atlassianOwn) : '';
    const confluenceToken = confluence.enabled && !oauth ? (shared && process.env.CONFLUENCE_API_TOKEN) || token('JIRA_API_TOKEN', 'Confluence', atlassianOwn) : '';
    // The workspace's own Figma token (set by an Admin, stored encrypted) wins; the default organization falls back to FIGMA_TOKEN.
    const figmaToken = figma.enabled ? ((await storedFigmaToken(this.store)) ?? token('FIGMA_TOKEN', 'Figma', 'this workspace has no Figma token of its own. An Admin sets it in Settings → Integrations → Figma.')) : '';
    const tasks: Promise<void>[] = [];
    if (jira.enabled) tasks.push(fetchJira({ ...jira, apiToken: jiraToken, oauth }).then((r) => void (ctx.requirements = r)));
    if (confluence.enabled) tasks.push(fetchConfluence({ ...confluence, apiToken: confluenceToken, oauth }).then((d) => void (ctx.documents = d)));
    if (figma.enabled) tasks.push(fetchFigma({ token: figmaToken, fileKeys: figma.fileKeys, apiBase: process.env.CI_FIGMA_API_BASE }).then((f) => void (ctx.frames = f)));
    await Promise.all(tasks);
    return ctx;
  }

  /**
   * The AI reviewer this workspace may use: the organization's model from the suite when it set one (AN14,
   * suite-model.ts; no platform limit, the organization pays its gateway), else the platform's model when there is one
   * (T4), within its monthly limit; none when the workspace says `never` (it sends nothing to a model, the suite's and
   * the platform's AI included) or has no provider. `note` says why there is no reviewer when the suite's model is off.
   */
  async aiAnalyzer(settings: Settings): Promise<{ analyzer?: SemanticAnalyzer; prices: AiPrices; source: 'suite' | 'own'; note?: string }> {
    const platform = this.aiPlatform;
    const prices = platform?.config?.prices ?? {};
    if (settings.ai.runOn === 'never') return { prices, source: 'own' };
    const suite = await this.suiteModel?.(settings.ai.effort);
    if (suite?.source === 'suite') return 'analyzer' in suite ? { analyzer: suite.analyzer, prices: {}, source: 'suite' } : { prices: {}, source: 'suite', note: suite.note };
    // The providers' keys are the server's shared secrets: another organization reaches them only through the platform's
    // model (whose provider and address the workspace cannot change), never with a provider or address of its own.
    const keys = platform?.config || this.sharedSecrets();
    const own = !keys ? undefined : createSemanticAnalyzer(effectiveAi(settings.ai, platform?.config), {
      anthropicApiKey: process.env.ANTHROPIC_API_KEY,
      openaiApiKey: process.env.OPENAI_API_KEY,
      azureOpenaiApiKey: process.env.AZURE_OPENAI_API_KEY,
      customApiKey: process.env.CUSTOM_AI_API_KEY,
    });
    return { analyzer: own && platform?.budget ? budgeted(own, platform.budget, platform.workspace, prices) : own, prices, source: 'own' };
  }

  /** Serialized analysis run. `aiKeys` = items explicitly requested for AI review. */
  analyze(reason: string, opts: { aiKeys?: string[] } = {}): Promise<AnalysisResult> {
    const run = this.queue.then(() => this.doAnalyze(reason, opts));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async doAnalyze(reason: string, opts: { aiKeys?: string[] }): Promise<AnalysisResult> {
    this.state.running = true;
    this.emit('status', { running: true, reason });
    try {
      const settings = await this.store.settings();
      const [context, stored, approvals, previous, humanQuestions, questionGroups, meToo] = await Promise.all([this.loadContext(settings), this.store.decisions().then(activeDecisions), this.store.approvals(), this.store.snapshot(), this.store.humanQuestions(), this.store.questionGroups(), this.store.meToo()]);
      const decisions = withRepoDecisions(stored, context);

      const { analyzer, prices, note: aiNote } = await this.aiAnalyzer(settings);
      this.aiCache ??= await this.store.aiCache();
      const cacheSize = this.aiCache.size;
      const audits: Promise<void>[] = [];

      const autoCloseLog = await this.store.autoCloseLog();
      // A2a: a proposal a person rejected or reopened is not made again.
      const suppressedAnswers = autoCloseLog.filter((e) => e.outcome === 'rejected' || e.outcome === 'reopened').map((e) => e.proposalId);
      const runAnalysis = (decs: typeof decisions) => analyzeProject(context, {
        decisions: decs,
        approvals,
        previous: previous ?? undefined,
        policy: settings.policy,
        suppressedAnswers,
        humanQuestions,
        questionGroups,
        meToo,
        ai: analyzer
          ? {
              analyzer,
              cache: this.aiCache!,
              maxCharsPerSource: settings.security.maxCharsPerSource,
              redactPersonalData: settings.security.redactPersonalData,
              cacheOnly: settings.ai.runOn === 'on_demand',
              prices,
              onlyKeys: new Set(opts.aiKeys ?? []),
              onAudit: (rec) => {
                // A call the limit refused never reached the model: one note in the result, not one audit entry per item.
                if (settings.security.auditAiDecisions && !rec.cached && !rec.error?.startsWith(BUDGET_PREFIX)) {
                  audits.push(
                    this.store.audit({
                      at: rec.at,
                      kind: 'ai_call',
                      actor: `${rec.provider}/${rec.model}`,
                      summary: rec.error
                        ? `AI review of ${rec.itemKey} failed: ${rec.error}`
                        : `AI reviewed ${rec.itemKey}: ${rec.findings} findings (${rec.discarded} discarded without evidence), ${rec.challenges} questions${usageNote(rec)}`,
                      // Telemetry is numbers, not source content, so it is kept when evidence sources are not recorded.
                      details: settings.security.recordEvidenceSources ? rec : pick(rec, ['inputHash', 'latencyMs', 'usage', 'costUsd']),
                    }),
                  );
                }
              },
            }
          : undefined,
      });
      let { result, snapshot, graph } = await runAnalysis(decisions);

      // A2a: log each new answer proposal once; under `apply` record it as the automat's decision and analyze again.
      const known = new Set(autoCloseLog.map((e) => e.proposalId));
      const proposals = result.items.flatMap((i) => i.findings.filter((f) => f.answer));
      await recordAutoClose(this.store, proposals.filter((f) => !known.has(f.answer!.id)).map((f) => ({ event: proposalEvent(f, 'proposed', result.analyzedAt), question: f.question!.text, actor: f.answer!.rule })));
      if (autoCloseOf(settings.policy) === 'apply' && proposals.length) {
        const at = new Date().toISOString();
        const applied: { f: (typeof proposals)[number]; id: string }[] = [];
        await this.store.updateDecisions((all) => {
          let next = all;
          for (const f of proposals) {
            const r = recordDecision(next, autoCloseDecision(f, { by: AUTO_CLOSE_ACTOR, at, automatic: true }));
            next = r.all;
            applied.push({ f, id: r.decision.id });
          }
          return next;
        });
        await recordAutoClose(this.store, applied.map(({ f, id }) => ({ event: proposalEvent(f, 'applied', at, { by: AUTO_CLOSE_ACTOR, decisionId: id }), question: f.question!.text, actor: f.answer!.rule })), this.autoCloseSink);
        ({ result, snapshot, graph } = await runAnalysis(withRepoDecisions(await this.store.decisions().then(activeDecisions), context)));
      }
      await Promise.all(audits);
      result = withBudgetNote(result);
      // The organization's model is set but cannot be used now (no credential, model gone, suite unreachable): say so.
      if (aiNote) result = { ...result, ai: { ...result.ai, errors: [...result.ai.errors, aiNote] } };
      if (this.aiCache.size !== cacheSize) await this.store.saveAiCache(this.aiCache);

      if (result.invalidatedApprovals?.length) {
        const revoked = new Set(result.invalidatedApprovals);
        await this.store.updateApprovals((all) => all.filter((a) => !revoked.has(a.itemKey)));
        for (const key of revoked)
          await this.store.audit({ at: result.analyzedAt, kind: 'approval_removed', actor: 'system', summary: `Approval of ${key} revoked: its specification changed in meaning (drift reaction: invalidate)` });
      }
      await this.store.saveSnapshot(snapshot);
      if (result.drift.length) await this.store.appendDriftLog(result.drift);
      await this.store.appendHistory({
        at: result.analyzedAt,
        healthy: result.counts.healthy,
        needsAttention: result.counts.needsAttention,
        critical: result.counts.critical,
        readiness: result.metrics.readiness,
        specificationHealth: result.metrics.specificationHealth,
        decisionDebt: result.metrics.decisionDebt.critical + result.metrics.decisionDebt.important + result.metrics.decisionDebt.minor,
      });
      await this.store.audit({ at: result.analyzedAt, kind: 'analysis', actor: 'system', summary: `Analysis (${reason}): ${result.counts.critical} critical, ${result.counts.needsAttention} need attention, ${result.drift.length} drift events in ${result.durationMs} ms` });

      this.state = { result, graph, context, running: false, lastReason: reason, repoProblems: this.state.repoProblems };
      this.startCommentFindings(settings, context, analyzer);
      this.emit('analysis', { at: result.analyzedAt, reason, drift: result.drift.length });
      this.emit('status', { running: false });
      return result;
    } catch (e) {
      this.state.running = false;
      this.state.lastError = errorMessage(e);
      this.emit('status', { running: false, error: this.state.lastError });
      throw e;
    }
  }

  /**
   * AN12: after an analysis, the stories whose Jira issue changed have their comments read and, when the filtered
   * comments changed, the model proposes findings (comment-findings.ts). It never holds the analysis; a pass already
   * running is not started twice. The story screen hears of new proposals through the `comments` event.
   */
  private startCommentFindings(settings: Settings, context: ProjectContext, analyzer: SemanticAnalyzer | undefined) {
    if (this.commentsRun || this.repo || !readsComments(settings)) return;
    const run = (async () => {
      const jira = await this.jiraCredentials(settings);
      const outcome = await refreshCommentFindings({ store: this.store, settings, context, analyzer, readComments: (key) => fetchJiraComments(jira, key) });
      if (outcome.read) this.emit('comments', { read: outcome.read, modelCalls: outcome.modelCalls });
      return outcome;
    })()
      .catch(async (e) => {
        await this.store.audit({ at: new Date().toISOString(), kind: 'comment_finding', actor: 'system', summary: `Reading stories' comments failed: ${errorMessage(e).slice(0, 300)}` });
        return undefined;
      })
      .finally(() => (this.commentsRun = undefined));
    this.commentsRun = run;
    this.background?.(run);
  }

  /** Jira's credentials as the sync uses them: the organization's Atlassian connection, else the server's token. */
  private async jiraCredentials(settings: Settings) {
    const jira = settings.integrations.jira;
    const oauth = this.atlassian ? await this.atlassian.accessFor() : undefined;
    if (oauth) return { ...jira, apiToken: '', oauth };
    if (!this.sharedSecrets()) throw new Error("Jira: this organization has no connection of its own. The server's shared token serves only the default organization.");
    const apiToken = process.env.JIRA_API_TOKEN;
    if (!apiToken) throw new Error('Missing environment variable JIRA_API_TOKEN');
    return { ...jira, apiToken };
  }

  async approve(key: string, { actor: by, via }: { actor: string; via?: Principal }, forced?: { reason: string }, pdiDecision?: string) {
    const { result, graph } = this.state;
    const item = result?.items.find((i) => i.key === key);
    if (!item || !graph) throw new Error(`Unknown item ${key}`);
    const approval: Approval = { itemKey: key, approvedAt: new Date().toISOString(), approvedBy: by, ...approvalBaseline(graph, item), ...(forced && { forced: true, reason: forced.reason }), ...(pdiDecision && { decision: pdiDecision }) };
    await this.store.updateApprovals((all) => [...all.filter((a) => a.itemKey !== key), approval]);
    const summary = forced
      ? `${key} force-approved despite blocking issues (${item.blockingIssues.join('; ') || 'none'}). Reason: ${forced.reason}`
      : `${key} approved as ready for implementation (health ${item.health})${pdiDecision ? ` by pdi decision ${pdiDecision}` : ''}`;
    await this.store.audit({ at: approval.approvedAt, kind: 'approval', actor: by, via, summary });
  }

  async applyDemoScenario(id: string) {
    const s = DEMO_SCENARIOS.find((x) => x.id === id);
    if (!s) throw new Error(`Unknown scenario ${id}`);
    await this.store.updateDemoContext((saved) => {
      const ctx = saved ?? demoProject();
      s.apply(ctx);
      return ctx;
    });
    await this.store.audit({ at: new Date().toISOString(), kind: 'demo_change', actor: 'demo', summary: s.title });
  }

  async resetDemo() {
    await this.store.saveDemoContext(null);
  }

  /**
   * Why analyses that nobody asked for (the schedule, source webhooks) wait, e.g. a paused beta team
   * (docs/BETA-ENROLLMENT-PLAN.md); undefined = they run. Requests are held at the HTTP layer.
   */
  hold?: string;

  /** (Re)configure the scheduler from settings. */
  async reschedule() {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    if (process.env.CI_DISABLE_SCHEDULE === 'true') return;
    const s = await this.store.settings();
    const minutes = s.schedule.mode === 'continuous' ? 5 : s.schedule.mode === 'interval' ? Math.max(1, s.schedule.intervalMinutes) : 0;
    if (minutes) this.timer = setInterval(() => void (this.hold ? undefined : this.analyze(`scheduled (${minutes} min)`).catch(() => undefined)), minutes * 60_000);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }
}

/** The refusals of the AI limit, one per item, as a single note. */
function withBudgetNote(result: AnalysisResult): AnalysisResult {
  const refused = result.ai.errors.filter((e) => e.includes(BUDGET_PREFIX));
  if (!refused.length) return result;
  const note = refused[0]!.slice(refused[0]!.indexOf(BUDGET_PREFIX));
  return { ...result, ai: { ...result.ai, errors: [...result.ai.errors.filter((e) => !e.includes(BUDGET_PREFIX)), note] } };
}

const usageNote = (rec: AiAuditRecord) =>
  rec.usage ? `; ${rec.usage.inputTokens} input / ${rec.usage.outputTokens} output tokens${rec.costUsd === undefined ? '' : `, $${rec.costUsd.toFixed(4)}`}` : '';

const pick = <T extends object, K extends keyof T>(o: T, keys: K[]): Partial<Pick<T, K>> => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]])) as Partial<Pick<T, K>>;
