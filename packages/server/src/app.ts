import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import fastifyStatic from '@fastify/static';
import fastifySwagger from '@fastify/swagger';
import { existsSync } from 'node:fs';
import { APPROVE_GATE, RULES, isGatewayModel, type AiEffort, changeKeyOf, changeReadiness, mergeChangeReadiness, parseGateDecided, PDI_ORGANIZATION, workspacePath, type AnalysisResult, type ChangeReadiness } from '@ci/core';
import { Access } from './access.js';
import { Accounts, orgMark, SESSION_COOKIE, LOGIN_COOKIE, type InvitedRole, type Org } from './accounts.js';
import { ROLES, type Role } from './roles.js';
import { BETA_REAL_DATA, BETA_REFERENCE, BETA_SOURCES, BetaEnrollments, CONFIRM_HOURS, applicationLimiter, betaView, entrySurveyPending, measured, statusAt, surveyStates, type BetaApplication, type BetaEnrollment } from './beta.js';
import { SURVEYS } from './beta-surveys.js';
import { betaMails, runBetaJob } from './beta-job.js';
import { PAUSE_AFTER_DAYS } from './beta-lifecycle.js';
import { mailerFromEnv, type Mailer } from './mailer.js';
import { checkRlsRole, securityHeaders, trustProxyFrom } from './production.js';
import { AiBudget, aiPlatformFrom, type AiPlatformConfig, type BudgetStatus } from './ai-budget.js';
import { Alerts, databaseResponds, heartbeat } from './monitoring.js';
import { LOCAL_PEOPLE, MemoryMailer, localBetaMode, shiftedClock } from './beta-local.js';
import { PostHogSink, Usage, triggerOf, usageReport, type UsageEventName, type UsageSink } from './usage.js';
import { SUITE_CALLBACK_PATH, SUITE_LOGIN_COOKIE, SuiteLogin, checkIssuer, suiteLoginConfig, type SuiteLoginConfig } from './suite-login.js';
import { SUITE_STORIES_PER_MINUTE, SUITE_STORIES_PREFIX, storyOrganization, storyReader, suiteStory, type SuiteStory } from './suite-stories.js';
import { SUITE_CRITERIA_PATH, SUITE_CRITERIA_PER_MINUTE, ServiceTokenVerifier, TokenRefused, criteriaClients, criteriaOf, type Criterion } from './suite-criteria.js';
import { CALLBACK_PATH, ConnectError, STATE_COOKIE, connectConfigFromEnv, cookieValue, stateCookie, type ConnectConfig } from './connections.js';
import type { Engine } from './engine.js';
import { PdiLink, pdiSignatureProblem, type PdiOptions } from './pdi.js';
import { SuiteDecisions, type SuiteDecisionsOptions } from './suite-decisions.js';
import { SuiteApps } from './suite-apps.js';
import { MODEL_PATH, SUITE_MODEL_PER_MINUTE, SuiteModel, isOrganization, isPerson, modelSignatureProblem, suiteModelSettings, type ModelChoice } from './suite-model.js';
import { addQuestion, parseChannelQuestion, suggestWording, type ChannelsOptions } from './questions.js';
import { ORGANIZATION_PATTERN, SUITE_CONNECTIONS_PATH, SUITE_CONNECTIONS_PER_MINUTE, contractTime, placesOf, readWorkspaceSources, suiteAppId, suiteConnectionsSecret, suiteSignatureProblem, summarizeConnections, toolsUsed, type ConnectionsSummary } from './suite-connections.js';
import { ApiTokens, isOrgToken, TOKEN_SCOPES, type TokenScope } from './api-tokens.js';
import { actorOf, guardConfigFromEnv, httpError, notFound, registerGuards, registerProblemHandler, type GuardConfig } from './http.js';
import { ensure, who, withoutSecret, workspaceRoutes } from './routes-workspace.js';
import { MUTATION, NEW_WORKSPACE_ID_PATTERN, WORKSPACE_ID_PATTERN, approvalRequestBody, changeParams, errors, suiteDecisionsQuery, oauthCallbackQuery, problem, workspaceBody, workspaceDeleteBody, workspaceParams, workspaceRenameBody } from './schemas.js';
import type { AuditEntry, Store } from './store.js';
import { APP_VERSION } from './version.js';
import pg from 'pg';
import { migrate } from './backend.js';
import { DEFAULT_WORKSPACE, ERASE_AFTER_DAYS, FileStorage, PgStorage, installationSpace, WorkspaceExistsError, WorkspaceRefusedError, Workspaces, type Storage, type Workspace } from './workspaces.js';

export { awsCredentialsConfigured } from './routes-workspace.js';

export interface AppOptions {
  dataDir: string;
  webDir?: string;
  /** Server log on stdout, or to a stream of your own. */
  logger?: boolean | { stream: { write(line: string): void } };
  /** Defaults to CI_ADMIN_TOKEN. */
  adminToken?: string;
  /** Defaults to CI_READ_TOKEN. */
  readToken?: string;
  /** Defaults to CI_ALLOWED_HOSTS (comma-separated). */
  allowedHosts?: string[];
  /** Defaults to CI_ALLOWED_ORIGINS (comma-separated). */
  allowedOrigins?: string[];
  /** Defaults to CI_CONNECT_MODE, CI_PUBLIC_URL and the ATLASSIAN_* variables. */
  connect?: ConnectConfig;
  /** pdi link (F4); defaults to PDI_EVENTS_URL and PDI_SIGNING_SECRET. */
  pdi?: PdiOptions;
  /** D9: the copy of the suite decision index; defaults to CI_SUITE_DECISIONS_CMD. */
  suiteDecisions?: SuiteDecisionsOptions;
  /** DI Channels link (step 16); defaults to CI_CHANNELS_SIGNING_SECRET. */
  channels?: ChannelsOptions;
  /** The connections summary for the suite console (di-contract 0.29.0); defaults to CI_SUITE_CONNECTIONS_SECRET. */
  suiteConnections?: { secret?: string };
  /** The applications whose suite service accounts may read a story's criteria (`CI_SUITE_CRITERIA_CLIENTS`). */
  suiteCriteriaClients?: string[];
  /** Postgres instead of files (F5); defaults to CI_DATABASE_URL. Empty = files in `dataDir`. */
  databaseUrl?: string;
  /** Defaults to CI_AUTH_MODE: `token` (machines and loopback) or `accounts` (people log in with Atlassian). */
  authMode?: 'token' | 'accounts';
  /** Defaults to CI_BOOTSTRAP_EMAIL: the Atlassian e-mail of the first Owner. */
  bootstrapEmail?: string;
  /** Defaults to CI_OPERATOR_EMAILS (comma-separated): who may open organizations (docs/ORGANIZATIONS-PLAN.md). */
  operatorEmails?: string[];
  /** Login through the suite's identity service beside Atlassian (docs/SUITE-LOGIN-PLAN.md); defaults to CI_SUITE_*. */
  suite?: SuiteLoginConfig;
  /** The suite's app switcher (di-contract 0.38.0): the applications list; defaults to one made from `suite`. */
  suiteApps?: SuiteApps;
  /**
   * The organization's model from the suite (AN14 step 3, src/suite-model.ts); defaults to one made from `suite` and
   * CI_SUITE_MODEL_* / CI_AI_GATEWAY_*; `false` = none (each workspace's own AI settings, as before).
   */
  suiteModel?: SuiteModel | false;
  /** Who gets the monitoring alerts (T6); defaults to CI_ALERT_EMAILS, else CI_OPERATOR_EMAILS. */
  alertEmails?: string[];
  /** The platform's AI and its limits (T4); defaults to CI_AI_PROVIDER and friends; `false` = none. */
  aiPlatform?: AiPlatformConfig | false;
  /** Closed beta (docs/BETA-ENROLLMENT-PLAN.md): its length, default CI_BETA_WEEKS or 8. */
  betaWeeks?: number;
  /** Whether teams may apply; default true unless CI_BETA_APPLICATIONS=closed. */
  betaApplicationsOpen?: boolean;
  /** The beta form asks the contact to confirm the e-mail address first (F5; default on). */
  betaConfirm?: boolean;
  /** Days a survey may be past due before analyses pause; default CI_BETA_PAUSE_AFTER_DAYS or 7. */
  betaPauseAfterDays?: number;
  /** Where the beta's mails go; default Resend with RESEND_API_KEY and CI_MAIL_FROM, else the log. */
  mailer?: Mailer;
  /** Where usage events go besides our own log (T8); default PostHog with POSTHOG_API_KEY, else none. */
  usageSink?: UsageSink;
  /** The local beta walkthrough (docs/BETA-LOCAL.md); default CI_BETA_LOCAL=1. Only on loopback outside production. */
  betaLocal?: boolean;
}

/** Task pre-checks (POST /check) one client may run per minute, across all workspaces. */
export const CHECKS_PER_MINUTE = 30;

/** A workspace's part of the pdi changes: its analysis and the changes of its stories. */
interface ChangePart {
  w: Workspace;
  result: AnalysisResult;
  changes: ChangeReadiness[];
}

/**
 * The server. `engine` and `store` are those of the `default` workspace (F5, docs/WORKSPACES-F5-PLAN.md); the others
 * are in `workspaces`.
 */
export async function buildApp(opts: AppOptions): Promise<{ app: FastifyInstance; storage: Storage; engine: Engine; store: Store; pdi: PdiLink; deliverPdi: () => Promise<void>; workspaces: Workspaces; accounts: Accounts; betaJob: (now?: number) => Promise<void>; usage: Usage; alerts: Alerts; settle: () => Promise<void> }> {
  const authMode = opts.authMode ?? process.env.CI_AUTH_MODE ?? 'token';
  if (authMode !== 'token' && authMode !== 'accounts') throw new Error(`CI_AUTH_MODE must be "token" or "accounts", not "${authMode}".`);
  const connect = opts.connect ?? connectConfigFromEnv();
  // The local beta walkthrough: fake login, in-app mailbox, a clock that moves forward. Refused off loopback.
  const local = localBetaMode({ ...process.env, ...(opts.betaLocal !== undefined && { CI_BETA_LOCAL: opts.betaLocal ? '1' : '0' }) }, { publicUrl: connect.publicUrl, authMode });
  if (local.refused) throw new Error(local.refused);
  const clock = local.enabled ? shiftedClock() : undefined;
  const localMail = local.enabled && !opts.mailer ? new MemoryMailer() : undefined;
  // Strict bodies: unknown properties and wrong types are rejected, not silently dropped or coerced.
  const app = Fastify({
    // Request lines never carry a webhook secret from the query string (T9).
    logger: opts.logger
      ? { ...(typeof opts.logger === 'object' && opts.logger), serializers: { req: (req: FastifyRequest) => ({ method: req.method, url: withoutSecret(req.url), host: req.host, remoteAddress: req.ip, remotePort: req.socket?.remotePort }) } }
      : false,
    // Behind the hosting's load balancer (CI_TRUST_PROXY = its number of hops), req.ip is the client's address.
    trustProxy: trustProxyFrom(process.env.CI_TRUST_PROXY),
    ajv: { customOptions: { removeAdditional: false, coerceTypes: false, allErrors: true } },
  });
  // Security headers on every response (docs/DEPLOYMENT.md): no foreign scripts, no framing, HSTS over https.
  const headers = securityHeaders(connect.publicUrl);
  app.addHook('onSend', async (_req, reply) => {
    for (const [k, v] of Object.entries(headers)) if (!reply.hasHeader(k)) reply.header(k, v);
  });
  let pdi!: PdiLink;
  /**
   * Step 9 of docs/plan-wielodostepnosc.md: the pdi link of each organization. The first organization (every workspace
   * in token mode) has `pdi`; another organization of the suite has its own, which sends its events with its alias in
   * `organization` and keeps its queue and state in the store of its first workspace. An organization without a suite
   * alias, or without a workspace, has none.
   */
  const orgLinks = new Map<string, PdiLink>();
  const pdiOf = (orgId: string | undefined): PdiLink | undefined => {
    if (!accounts.enabled || orgId === accounts.homeOrgId) return pdi;
    const alias = orgId ? accounts.org(orgId)?.suite : undefined;
    const store = access.workspacesOf(orgId)[0]?.store;
    if (!orgId || !alias || !store) return undefined;
    const known = orgLinks.get(orgId);
    if (known && known.store === store && known.organization === alias) return known;
    const link = new PdiLink(store, { ...pdiOptions, organization: alias });
    link.storeOf = (id) => workspaces.get(id)?.store;
    link.isForeign = async (id) => (await orgOfWorkspace(id)) !== orgId;
    orgLinks.set(orgId, link);
    return link;
  };
  /** Every pdi link there is: the first organization's and those of the other organizations of the suite. */
  const allPdiLinks = (): PdiLink[] => [pdi, ...(accounts.enabled ? accounts.allOrgs().filter((o) => o.id !== accounts.homeOrgId).flatMap((o) => pdiOf(o.id) ?? []) : [])];
  const deliverPdi = () => Promise.all(allPdiLinks().map((l) => l.deliver())).then(() => undefined);
  /** The organization of a workspace, also of one that was deleted (its entries may still be queued). */
  const orgOfWorkspace = async (id: string) => {
    const w = workspaces.get(id);
    return w ? access.organizationOf(w) : ((await workspaces.deleted()).filter((d) => d.id === id).at(-1)?.orgId ?? accounts.homeOrgId);
  };

  /** The pdi changes with the stories of every workspace of an organization (F5; the first one by default): each workspace is analysed first. */
  const changeParts = async (orgId?: string): Promise<ChangePart[]> =>
    Promise.all(
      (orgId === undefined || !accounts.enabled || orgId === accounts.homeOrgId ? access.firstWorkspaces() : access.workspacesOf(orgId)).map(async (w) => {
        const result = await ensure(w.engine);
        const prefix = (await w.store.settings()).integrations.jira.changeLabelPrefix || undefined;
        return { w, result, changes: changeReadiness(result.items, w.engine.state.context?.requirements ?? [], prefix) };
      }),
    );

  const databaseUrl = opts.databaseUrl ?? process.env.CI_DATABASE_URL ?? '';
  const pool = databaseUrl ? new pg.Pool({ connectionString: databaseUrl, max: 10 }) : undefined;
  if (pool) {
    // Row-level security keeps workspaces apart only for a role it applies to: refuse to serve people otherwise.
    const problem = await checkRlsRole(pool);
    if (problem && process.env.NODE_ENV === 'production') throw new Error(`CI_DATABASE_URL: ${problem}. Use a role without SUPERUSER and BYPASSRLS (docs/DEPLOYMENT.md).`);
    if (problem) console.warn(`Warning — CI_DATABASE_URL: ${problem}. Fine for a local test, never in production.`);
    await migrate(pool);
  }
  const storage: Storage = pool ? new PgStorage(pool) : new FileStorage(opts.dataDir);
  /** Resolves when the background work (e.g. the beta job after a join, R2's wording suggestion) is done. */
  let settle: () => Promise<void> = async () => undefined;
  /** Work that must not hold a response but must finish before the server closes. */
  const background = new Set<Promise<unknown>>();
  const inBackground = (work: Promise<unknown>) => {
    const p = work.catch((e) => app.log.error(e)).finally(() => background.delete(p));
    background.add(p);
  };
  settle = async () => {
    while (background.size) await Promise.allSettled([...background]);
  };
  /** Usage measurement after each analysis (T8); set once the beta and the accounts are known. */
  let afterAnalysis: ((w: Workspace) => Promise<void>) | undefined;
  // The platform's AI and the monthly limit per workspace (T4, docs/AI-PLATFORM.md); none = each workspace's own AI.
  const aiPlatform = opts.aiPlatform !== undefined ? opts.aiPlatform || undefined : aiPlatformFrom(process.env);
  /** Set once the mailer is known: an alert to the operator when a workspace reaches its limit (T6). */
  let onAiLimit: (s: BudgetStatus) => void = () => undefined;
  const aiBudget = aiPlatform ? new AiBudget(installationSpace(storage), aiPlatform.defaultLimitUsd, (s) => onAiLimit(s)) : undefined;
  await aiBudget?.init();
  /** Workspaces an organization other than the first may have (CI_MAX_WORKSPACES_PER_ORG, default 3; T9). */
  const maxWorkspacesPerOrg = Number(process.env.CI_MAX_WORKSPACES_PER_ORG) > 0 ? Number(process.env.CI_MAX_WORKSPACES_PER_ORG) : 3;
  // The hosted service (accounts mode) encrypts every workspace's stored context at rest (docs/TRUST.md).
  const encryptAll = authMode === 'accounts' && !!process.env.CI_ENCRYPTION_KEY;
  if (authMode === 'accounts' && !process.env.CI_ENCRYPTION_KEY && process.env.NODE_ENV === 'production')
    throw new Error('CI_ENCRYPTION_KEY is required in production with CI_AUTH_MODE=accounts: every workspace is encrypted at rest.');
  const workspaces = new Workspaces(storage, connect, async (w) => {
    w.store.alwaysEncrypt = encryptAll;
    // People log in: a workspace's settings may not name files on the server (T9).
    w.engine.allowServerFiles = authMode !== 'accounts';
    // Decision 7: the server's shared tokens and AI keys serve only the default organization's workspaces.
    w.engine.sharedSecrets = () => access.isFirst(w);
    if (aiPlatform) w.engine.aiPlatform = { config: aiPlatform, budget: aiBudget, workspace: w.id };
    // AN14: the organization's model, for the workspaces of the installation's suite organization (decided at each call).
    w.engine.suiteModel = (effort) => modelChoiceOf(w, effort);
    w.engine.background = inBackground;
    /** A2b: decided A2a steps go to pdi's registry as decision.recorded, with the item's CHG from its `change:` label. */
    w.sink = async (steps) => {
      const link = pdiOf(access.organizationOf(w));
      if (!link?.enabled) return;
      const prefix = (await w.store.settings()).integrations.jira.changeLabelPrefix || undefined;
      const requirements = w.engine.state.context?.requirements ?? (await w.store.demoContext())?.requirements ?? [];
      await link.enqueueDecisions(steps, (key) => changeKeyOf(requirements.find((r) => r.key === key)?.labels ?? [], prefix), w.id === DEFAULT_WORKSPACE ? undefined : w.id);
      void link.deliver().catch((e) => app.log.error(e));
    };
    w.engine.autoCloseSink = w.sink;
    /** D5: a person's decisions and their withdrawal go to pdi's registry too, with the item's CHG. */
    w.decisionSink = async (d) => {
      const link = pdiOf(access.organizationOf(w));
      if (!link?.enabled) return;
      const prefix = (await w.store.settings()).integrations.jira.changeLabelPrefix || undefined;
      const requirements = w.engine.state.context?.requirements ?? (await w.store.demoContext())?.requirements ?? [];
      await link.enqueueHumanDecision(d, changeKeyOf(requirements.find((r) => r.key === d.itemKey)?.labels ?? [], prefix), w.id === DEFAULT_WORKSPACE ? undefined : w.id);
      void link.deliver().catch((e) => app.log.error(e));
    };
    // After every analysis: readiness of the labelled changes across all workspaces to pdi, then whatever is due (F4).
    w.engine.on('analysis', () => {
      const work = afterAnalysis?.(w);
      if (work) void usage.watch(work).catch((e) => app.log.warn({ err: String(e) }, 'usage after analysis failed'));
    });
    w.engine.on('analysis', () => {
      const orgId = access.organizationOf(w);
      const link = pdiOf(orgId);
      if (!link?.enabled || !w.engine.state.result) return;
      link.schedule(async () => link.enqueue(mergeChangeReadiness((await changeParts(orgId)).map((p) => p.changes))));
      void link.deliver().catch((e) => app.log.error(e));
    });
    if (pdi) await w.engine.reschedule();
  });
  await workspaces.init();
  if (workspaces.moved.spaces) app.log.info(workspaces.moved, 'workspaces moved to their organizations in the database');
  const main = workspaces.default;
  // pdi's queue and state live with `default`; the hooks above read the link only once something happens.
  const pdiOptions: PdiOptions = { publicUrl: connect.publicUrl, ...opts.pdi, organization: undefined };
  pdi = new PdiLink(main.store, pdiOptions);
  const suite = new SuiteDecisions(main.store, opts.suiteDecisions);
  pdi.storeOf = (id) => workspaces.get(id)?.store;
  pdi.isForeign = async (id) => accounts.enabled && (await orgOfWorkspace(id)) !== accounts.homeOrgId;

  const suiteCfg = opts.suite ?? suiteLoginConfig();
  if (suiteCfg) checkIssuer(suiteCfg.issuer);
  // People, their roles and sessions live outside every workspace (docs/ACCOUNTS-PLAN.md).
  const accounts = new Accounts(installationSpace(storage), {
    enabled: authMode === 'accounts',
    publicUrl: connect.publicUrl,
    clientId: connect.atlassian.clientId,
    clientSecret: connect.atlassian.clientSecret,
    bootstrapEmail: opts.bootstrapEmail ?? (process.env.CI_BOOTSTRAP_EMAIL || undefined),
    operatorEmails: opts.operatorEmails ?? (process.env.CI_OPERATOR_EMAILS ?? '').split(',').map((e) => e.trim()).filter(Boolean),
    sessionsNeverExpire: local.enabled,
    suiteOrganization: suiteCfg?.organization,
  });
  if (accounts.enabled) await accounts.init();
  // The tokens an organization's Admin issues for its machines (docs/plan-wielodostepnosc.md, step 6).
  const apiTokens = new ApiTokens(installationSpace(storage));
  if (accounts.enabled) await apiTokens.init();
  const access = new Access(accounts, workspaces);
  if (accounts.enabled) await moveForeignOutbox();
  /**
   * Step 5 of docs/plan-wielodostepnosc.md: what another organization queued in the first one's pdi outbox (before
   * 0.3.0) moves to the store of that organization's first workspace, where it stays unsent until its own pdi link
   * (step 9). Copied before it is removed, so a stop in between leaves a copy, never a loss; an organization with no
   * workspace left keeps its entries where they are, still neither sent nor shown (`pdi.isForeign`).
   */
  async function moveForeignOutbox() {
    const deleted = await workspaces.deleted();
    const orgOf = (id: string) => {
      const w = workspaces.get(id);
      return w ? access.organizationOf(w) : (deleted.filter((d) => d.id === id).at(-1)?.orgId ?? accounts.homeOrgId);
    };
    const moving = new Map<Store, string[]>();
    for (const e of await main.store.pdiOutbox()) {
      const orgId = e.workspace && orgOf(e.workspace);
      if (!orgId || orgId === accounts.homeOrgId) continue;
      const target = access.workspacesOf(orgId)[0]?.store;
      if (target) moving.set(target, [...(moving.get(target) ?? []), e.event.id]);
    }
    if (!moving.size) return;
    const all = await main.store.pdiOutbox();
    for (const [target, ids] of moving) {
      const entries = all.filter((e) => ids.includes(e.event.id));
      await target.updatePdiOutbox((own) => [...own, ...entries.filter((e) => !own.some((o) => o.event.id === e.event.id))]);
    }
    const moved = new Set([...moving.values()].flat());
    await main.store.updatePdiOutbox((own) => own.filter((e) => !moved.has(e.event.id)));
    app.log.info(`Moved ${moved.size} pdi event(s) of other organizations out of the first organization's outbox.`);
  }
  // Only now: an analysis has to know whose workspace it is in (its decisions may go to pdi).
  for (const w of workspaces.all()) await w.engine.reschedule();
  // The connections summary for the suite console (below); a secret that is too short stops the start.
  const suiteConnectionsKey = suiteConnectionsSecret(opts.suiteConnections ? { CI_SUITE_CONNECTIONS_SECRET: opts.suiteConnections.secret } : process.env);
  // A story's criteria for DI Quality (src/suite-criteria.ts): only with the suite configured, checked by its own tokens.
  const criteriaTokens = suiteCfg ? new ServiceTokenVerifier(suiteCfg, opts.suiteCriteriaClients ?? criteriaClients()) : undefined;
  const suiteLogin = accounts.enabled && suiteCfg ? new SuiteLogin(suiteCfg, connect.publicUrl) : undefined;
  // The app switcher's list (src/suite-apps.ts), only for people who log in through the suite.
  const suiteApps = suiteLogin ? (opts.suiteApps ?? new SuiteApps(suiteCfg!, { log: (reason) => app.log.warn(`The suite applications list is unavailable: ${reason}`) })) : undefined;
  // The organization's model (AN14 step 3, src/suite-model.ts): read from the suite, called through its gateway. Only with
  // the suite configured; a short CI_SUITE_MODEL_SECRET, or one equal to the connections summary's, stops the start.
  const suiteModel =
    opts.suiteModel !== undefined
      ? opts.suiteModel || undefined
      : suiteCfg
        ? new SuiteModel(suiteCfg, suiteModelSettings(process.env, suiteCfg.clientId), { log: (reason) => app.log.warn(`The organization's model is unavailable: ${reason}`) })
        : undefined;
  /** What an analysis in `w` uses: the organization's model only in the installation's suite organization (as pdi). */
  /**
   * The suite alias of organization `orgId` (step 5 of docs/plan-wielodostepnosc.md): CI_SUITE_ORGANIZATION for the
   * first organization, as before, and the alias given to another organization; none for one outside the suite.
   */
  function suiteAliasOf(orgId: string | undefined, own: string | undefined): string | undefined {
    if (!accounts.enabled || orgId === accounts.homeOrgId) return own;
    return orgId ? accounts.org(orgId)?.suite : undefined;
  }
  /** Each organization's own model connection; one outside the suite uses the installation's settings, as before. */
  function modelChoiceOf(w: Workspace, effort?: AiEffort): Promise<ModelChoice> {
    const alias = suiteModel && suiteAliasOf(access.organizationOf(w), suiteModel.organization);
    if (!suiteModel || !alias) return Promise.resolve({ source: 'env' });
    return suiteModel.forOrganization(alias).choice(effort);
  }

  // The closed beta's applications and enrollments, beside the accounts (docs/BETA-ENROLLMENT-PLAN.md).
  const beta = new BetaEnrollments(installationSpace(storage), {
    weeks: opts.betaWeeks ?? (Number(process.env.CI_BETA_WEEKS) || 8),
    open: opts.betaApplicationsOpen ?? process.env.CI_BETA_APPLICATIONS !== 'closed',
    pauseAfterDays: opts.betaPauseAfterDays ?? (Number(process.env.CI_BETA_PAUSE_AFTER_DAYS) || PAUSE_AFTER_DAYS),
  });
  const pauseAfterDays = beta.cfg.pauseAfterDays!;
  const betaConfirm = opts.betaConfirm ?? process.env.CI_BETA_CONFIRM !== 'off';

  // ------------------------------------------------------------------ usage measurement (T8, docs/BETA-PLAN.md §8)
  const usage = new Usage(installationSpace(storage), {
    enabled: authMode === 'accounts' && process.env.CI_USAGE !== 'off',
    sink: opts.usageSink ?? (process.env.POSTHOG_API_KEY ? new PostHogSink(process.env.POSTHOG_API_KEY, process.env.POSTHOG_HOST || undefined) : undefined),
    secret: process.env.CI_USAGE_SECRET || undefined,
    log: (o, msg) => app.log.warn(o, msg),
  });
  if (usage.cfg.enabled) await usage.init();
  const usageTimer = usage.cfg.sink ? setInterval(() => void usage.flush(), 30_000) : undefined;
  usageTimer?.unref();
  const mailer = opts.mailer ?? localMail ?? mailerFromEnv((o, msg) => app.log.info(o, msg));
  const operatorEmails = opts.operatorEmails ?? (process.env.CI_OPERATOR_EMAILS ?? '').split(',').map((e) => e.trim()).filter(Boolean);

  // ------------------------------------------------------------------ monitoring (T6)
  const alertEmails = process.env.CI_ALERTS === 'off' ? [] : (opts.alertEmails ?? (process.env.CI_ALERT_EMAILS ? process.env.CI_ALERT_EMAILS.split(',').map((e) => e.trim()).filter(Boolean) : operatorEmails));
  const alerts = new Alerts(mailer, { to: alertEmails, publicUrl: connect.publicUrl, log: (o, msg) => app.log.warn(o, msg) });
  const alert = (...a: Parameters<Alerts['notify']>) => void alerts.notify(...a);
  onAiLimit = (s) => alert('ai_limit_reached', s.workspace, { month: s.month, limitUsd: s.limitUsd, spentUsd: s.spentUsd, change: 'the operator page → AI limits' });
  // An organization sees in its own audit when one of its tokens read a workspace: once per token, route and hour,
  // never what was read. (The admin token reads only the first organization's workspaces, decision 8.)
  const tokenUseNoted = new Map<string, number>();
  // Before the answer leaves (onSend), so the entry is there once the caller has its answer.
  app.addHook('onSend', async (req, reply, payload) => {
    const t = req.orgToken;
    if (req.principal !== 'org_token' || !t || reply.statusCode >= 400) return payload;
    const ws = /^\/api\/w\/([^/?]+)/.exec(req.url)?.[1];
    const w = workspaces.get(ws ? decodeURIComponent(ws) : DEFAULT_WORKSPACE);
    if (!w || access.organizationOf(w) !== t.orgId) return payload;
    const route = `${req.method} ${req.routeOptions.url ?? req.url.split('?')[0]}`;
    const key = `${t.id} ${w.id} ${route}`;
    const now = Date.now();
    if (now - (tokenUseNoted.get(key) ?? 0) < 3_600_000) return payload;
    tokenUseNoted.set(key, now);
    await w.store.audit({ at: new Date(now).toISOString(), kind: 'access', actor: t.name, via: 'org_token', summary: `The token "${t.name}" read ${route}` }).catch(() => undefined);
    return payload;
  });
  app.addHook('onResponse', async (req, reply) => {
    if (reply.statusCode >= 500 && req.url.split('?')[0] !== '/api/health') alert('server_error', `${req.method} ${req.routeOptions.url ?? req.url.split('?')[0]}`, { status: reply.statusCode, requestId: req.id });
  });
  /** A beta mail that must not fail the request: a failure is logged (the job retries its own mails). */
  const mailNow = (m: Parameters<Mailer['send']>[0]) => void mailer.send(m).catch((err) => app.log.warn({ err: String(err), subject: m.subject }, 'beta mail failed'));
  if (accounts.enabled) await beta.init();

  // ------------------------------------------------------------------ organizations (docs/ORGANIZATIONS-PLAN.md)
  /**
   * The id a new workspace gets for the one asked for: as it is in the first organization, with the organization's mark
   * elsewhere (docs/plan-wielodostepnosc.md, decision 9). An id another organization holds from before the marks gets one
   * too: a 409 would say that it exists. `default` stays the first organization's own everywhere.
   */
  function newWorkspaceId(asked: string, orgId: string | undefined) {
    const org = accounts.enabled && orgId ? accounts.org(orgId) : undefined;
    if (!org || asked === DEFAULT_WORKSPACE) return asked;
    const taken = workspaces.get(asked);
    return org.id === accounts.homeOrgId && (!taken || access.organizationOf(taken) === org.id) ? asked : `${asked}~${orgMark(org)}`;
  }
  /**
   * What the operator does for the installation names other organizations: it is audited in the first one, where the
   * operator works, but shown to operators only.
   */
  const auditInstallation = (e: AuditEntry) => main.store.audit({ ...e, installation: true });
  /** pdi belongs to the first organization: a person of another one does not see it. */
  const requirePdiVisible = (req: FastifyRequest) => {
    if (!access.inFirst(req)) throw httpError(404, `No API route ${req.method} ${req.url.split('?')[0]}`);
  };
  /** The pdi link of the request's organization (step 9); an organization without one does not see pdi. */
  const pdiFor = (req: FastifyRequest): { link: PdiLink; orgId: string | undefined } => {
    const orgId = access.organization(req);
    const link = pdiOf(orgId);
    if (!link) throw httpError(404, `No API route ${req.method} ${req.url.split('?')[0]}`);
    return { link, orgId };
  };

  /** Records a usage event of a workspace whose organization takes part in the beta and measures (T8). */
  const track = <E extends UsageEventName>(w: Workspace, event: E, props: Parameters<Usage['track']>[2] & object, userId?: string, at?: string) => {
    const orgId = access.organizationOf(w);
    if (!orgId || !usage.cfg.enabled || !measured(beta.forOrg(orgId))) return Promise.resolve();
    return usage.track(event, { orgId, workspace: w.id, userId, at }, props as never);
  };
  /** When each finding and drift event was first seen, per workspace (for `finding_shown` once and `age_hours`). */
  const seenDoc = (w: Workspace) => `usage-seen-${w.id}.json`;
  const platform = installationSpace(storage);
  await platform.init();
  const seenOf = async (w: Workspace) => ((await platform.read(seenDoc(w))) as Record<string, string> | undefined) ?? {};
  afterAnalysis = async (w) => {
    const orgId = access.organizationOf(w);
    const result = w.engine.state.result;
    if (!orgId || !result || !usage.cfg.enabled || !measured(beta.forOrg(orgId))) return;
    const findings = result.items.flatMap((i) => i.findings);
    const from = Date.parse(result.analyzedAt) - result.durationMs - 1000;
    const aiCalls = (await w.store.auditLog(500)).filter((e) => e.kind === 'ai_call' && Date.parse(e.at) >= from && Date.parse(e.at) <= Date.parse(result.analyzedAt) + 1000);
    const cost = aiCalls.reduce((sum, e) => sum + (typeof (e.details as { costUsd?: unknown } | undefined)?.costUsd === 'number' ? ((e.details as { costUsd: number }).costUsd) : 0), 0);
    await track(w, 'analysis_completed', { trigger: triggerOf(w.engine.state.lastReason), items: result.items.length, findings_open: findings.filter((f) => f.status === 'open').length, durationMs: result.durationMs, ai: result.ai.enabled, ai_calls: aiCalls.length, ai_cost_usd: cost }, undefined, result.analyzedAt);
    const seen = await seenOf(w);
    let changed = false;
    for (const f of findings) {
      if (seen[f.id]) continue;
      seen[f.id] = result.analyzedAt;
      changed = true;
      await track(w, 'finding_shown', { rule: f.ruleId, severity: f.severity, origin: f.origin }, undefined, result.analyzedAt);
    }
    for (const d of result.drift) {
      if (seen[`drift:${d.id}`]) continue;
      seen[`drift:${d.id}`] = result.analyzedAt;
      changed = true;
      await track(w, 'drift_detected', { kind: d.kind }, undefined, result.analyzedAt);
    }
    if (changed) await platform.write(seenDoc(w), seen);
  };

  /** Events from what people do, read from successful requests (the routes stay unaware of measurement). */
  const WS_PATH = /^\/api(?:\/w\/([^/]+))?\/(items\/([^/]+)(?:\/(approve|answers\/[^/]+))?|decisions)$/;
  app.addHook('onResponse', async (req, reply) => {
    if (!req.account || reply.statusCode >= 300 || !usage.cfg.enabled) return;
    await usage.watch(usageFromRequest(req));
  });
  async function usageFromRequest(req: FastifyRequest) {
    if (!req.account) return;
    const path = req.url.split('?')[0]!;
    try {
      if (req.method === 'POST' && /^\/api\/beta\/surveys\/[^/]+\/answers$/.test(path)) {
        const ws = access.workspacesOf(req.account.orgId)[0];
        if (ws) await track(ws, 'survey_answered', { survey: path.split('/')[4]!.replace(/-\d+$/, '') }, req.account.userId);
        return;
      }
      const m = WS_PATH.exec(path);
      if (!m) return;
      const w = access.workspace(req, m[1] ? decodeURIComponent(m[1]) : DEFAULT_WORKSPACE);
      const items = w.engine.state.result?.items ?? [];
      const key = m[3] && decodeURIComponent(m[3]);
      const item = key ? items.find((i) => i.key === key) : undefined;
      const user = req.account.userId;
      if (req.method === 'GET' && key && !m[4]) return void (await track(w, 'item_viewed', { type: item?.type ?? 'unknown' }, user));
      if (req.method === 'POST' && m[4] === 'approve') {
        const body = (req.body ?? {}) as { force?: boolean };
        return void (await track(w, 'item_approved', { forced: !!body.force, blocking_findings: item?.findings.filter((f) => f.blocks).length ?? 0 }, user));
      }
      if (req.method === 'POST' && m[4]?.startsWith('answers/')) {
        const proposal = decodeURIComponent(m[4].slice('answers/'.length));
        const f = item?.findings.find((x) => x.answer?.id === proposal);
        return void (await track(w, 'answer_proposal_judged', { outcome: String((req.body as { action?: string } | undefined)?.action ?? ''), rule: f?.ruleId ?? 'unknown' }, user));
      }
      if (req.method === 'POST' && m[2] === 'decisions') {
        const b = (req.body ?? {}) as { findingId?: string; questionId?: string; itemKey?: string; effect?: string };
        const findingId = b.findingId ?? b.questionId ?? '';
        const f = items.find((i) => i.key === b.itemKey)?.findings.find((x) => x.id === findingId);
        const firstSeen = (await seenOf(w))[findingId];
        await track(w, 'finding_decided', {
          rule: f?.ruleId ?? findingId.split(':')[0] ?? 'unknown',
          severity: f?.severity ?? 'unknown',
          origin: f?.origin ?? 'unknown',
          effect: b.effect ?? 'resolve',
          ...(firstSeen && { age_hours: (Date.now() - Date.parse(firstSeen)) / 3_600_000 }),
        }, user);
      }
    } catch (err) {
      req.log.warn({ err: String(err) }, 'usage event failed');
    }
  }

  const env = guardConfigFromEnv();
  const guard: GuardConfig = { adminToken: opts.adminToken ?? env.adminToken, readToken: opts.readToken ?? env.readToken, allowedHosts: opts.allowedHosts ?? env.allowedHosts, allowedOrigins: opts.allowedOrigins ?? env.allowedOrigins,
    mode: authMode,
    session: (req) => accounts.session(cookieValue(req.headers.cookie, SESSION_COOKIE)),
    orgToken: (secret) => (accounts.enabled ? apiTokens.find(secret) : undefined),
    devOpen: local.enabled,
  };

  await app.register(fastifySwagger, {
    openapi: {
      openapi: '3.0.3',
      info: {
        title: 'Continuous Intelligence for the SDLC',
        version: APP_VERSION,
        description:
          'State-changing calls need the admin token when CI_ADMIN_TOKEN is set; without it only loopback clients may change state. Reads need the read token (or the admin token) when CI_READ_TOKEN is set, except /api/health. ' +
          'Workspaces: the routes of a workspace are under /api/w/{ws}/…; the same routes under /api/… address the workspace "default".',
      },
      components: { securitySchemes: { adminToken: { type: 'http', scheme: 'bearer', description: 'CI_ADMIN_TOKEN' }, readToken: { type: 'http', scheme: 'bearer', description: 'CI_READ_TOKEN (the admin token reads too)' } } },
    },
  });
  app.addSchema(problem);
  registerProblemHandler(app);
  registerGuards(app, guard);

  /** A beta team analyses and connects Atlassian only after its entry survey, the baseline (docs/BETA-ENROLLMENT-PLAN.md). */
  const ENTRY_SURVEY_GATED = /^\/api(?:\/w\/[^/]+)?\/(?:analyze|items\/[^/]+\/ai-review|connections\/atlassian\/start)$/;
  /** A paused or ended beta team reads and answers surveys, nothing else changes (docs/BETA-ENROLLMENT-PLAN.md). */
  const STILL_ALLOWED = /^\/api\/(?:beta|auth|dev)\//;
  app.addHook('preHandler', async (req) => {
    if (!req.account || req.method === 'GET' || req.method === 'HEAD') return;
    const path = req.url.split('?')[0]!;
    const e = beta.forOrg(req.account.orgId);
    if (!e?.startedAt || STILL_ALLOWED.test(path)) return;
    const status = statusAt(e, Date.now(), pauseAfterDays);
    if (status === 'paused') throw httpError(403, `Analyses and changes are paused in the beta until the overdue survey is answered (Beta surveys). Your data stays.`);
    if (status === 'ended') throw httpError(403, 'The beta has ended: Quorum is read-only for your team now.');
    if (req.method === 'POST' && ENTRY_SURVEY_GATED.test(path) && entrySurveyPending(e))
      throw httpError(403, `Fill in the entry survey first: it takes about ${SURVEYS.entry.minutes} minutes and gives the beta its starting point.`);
  });

  // Every link has the same receiver and secret: with the first one's enabled, the others' are too.
  const pdiTimer = pdi.enabled ? setInterval(() => void deliverPdi().catch(() => undefined), 60_000) : undefined;
  pdiTimer?.unref();
  app.addHook('onClose', async () => {
    if (pdiTimer) clearInterval(pdiTimer);
    await deliverPdi().catch(() => undefined);
  });

  app.get('/api/openapi.json', { schema: { hide: true } }, async () => app.swagger());
  // For uptime monitors and Render's health check: 503 when the database does not answer within 2 s (T6). No error
  // text: the endpoint is public under any Host.
  app.get('/api/health', async (_req, reply) => {
    const database = pool ? ((await databaseResponds(() => pool.query('select 1'))) ? 'ok' : 'down') : 'none';
    if (database === 'down') {
      alert('database_down', 'GET /api/health', { storage: storage.kind });
      reply.status(503);
    }
    // Public: with several organizations the analysis state would be one organization's, told to everyone.
    const analysis = accounts.enabled && accounts.allOrgs().length > 1 ? {} : { running: main.engine.state.running, analysisFailed: !!main.engine.state.lastError };
    return { ok: database !== 'down', version: APP_VERSION, storage: storage.kind, database, ...analysis };
  });
  app.get('/api/rules', async () => RULES.map(({ id, name, description, appliesTo }) => ({ id, name, description, appliesTo })));

  // ------------------------------------------------------------------ workspaces (F5, docs/WORKSPACES-F5-PLAN.md)
  app.get('/api/workspaces', async (req) => access.workspaces(req).map(({ id, name }) => ({ id, name })));
  app.post<{ Body: { id: string; name?: string; by?: string } }>(
    '/api/workspaces',
    { schema: { summary: 'Create a workspace with its own sources, analysis and decisions', body: workspaceBody, response: errors(409, 422), ...MUTATION } },
    async (req, reply) => {
      const at = new Date().toISOString();
      try {
        const orgId = access.organization(req);
        // The AI limit is per workspace: a cap per organization keeps one team from multiplying it (T9).
        if (accounts.enabled && orgId !== accounts.homeOrgId && access.workspacesOf(orgId).length >= maxWorkspacesPerOrg)
          throw httpError(409, `An organization has at most ${maxWorkspacesPerOrg} workspaces in the beta. Ask the operator for more.`);
        const w = await workspaces.create(newWorkspaceId(req.body.id, orgId), req.body.name ?? req.body.id, at, accounts.enabled ? orgId : undefined);
        await access.auditOf(orgId).audit({ at, kind: 'workspace', ...who(req, req.body), summary: `Workspace ${w.id} (${w.name}) created` });
        return reply.status(201).send({ id: w.id, name: w.name });
      } catch (e) {
        if (e instanceof WorkspaceExistsError) throw httpError(409, e.message);
        throw e;
      }
    },
  );

  app.patch<{ Params: { ws: string }; Body: { name: string; by?: string } }>(
    '/api/workspaces/:ws',
    { schema: { summary: 'Rename a workspace (its id and addresses stay)', params: workspaceParams, body: workspaceRenameBody, response: errors(404, 422), ...MUTATION } },
    async (req) => {
      const before = access.workspace(req, req.params.ws).name;
      const at = new Date().toISOString();
      const w = await workspaces.rename(req.params.ws, req.body.name.slice(0, 100), at);
      await access.auditOf(access.organization(req)).audit({ at, kind: 'workspace', ...who(req, req.body), summary: `Workspace ${w.id} renamed from ${before} to ${w.name}` });
      return { id: w.id, name: w.name };
    },
  );

  /** Deleting moves the workspace's data aside for ERASE_AFTER_DAYS, then it is erased (T7); the id must be typed back. */
  app.delete<{ Params: { ws: string }; Body: { confirm: string; by?: string } }>(
    '/api/workspaces/:ws',
    { schema: { summary: `Delete a workspace: it stops, its Atlassian connection is dropped, and its data is erased after ${ERASE_AFTER_DAYS} days (until then an operator can restore it)`, params: workspaceParams, body: workspaceDeleteBody, response: errors(400, 404, 409, 422), ...MUTATION } },
    async (req) => {
      const id = req.params.ws;
      access.workspace(req, id);
      if (id === DEFAULT_WORKSPACE) throw httpError(409, 'The default workspace cannot be deleted.');
      if (req.body.confirm !== id) throw httpError(400, `Type the workspace id (${id}) in confirm to delete it.`);
      const at = new Date().toISOString();
      try {
        const { archivedTo, eraseAfter } = await workspaces.remove(id, at);
        await access.auditOf(access.organization(req)).audit({ at, kind: 'workspace', ...who(req, req.body), summary: `Workspace ${id} deleted; its data is erased for good on ${eraseAfter.slice(0, 10)} (until then an operator can restore it)` });
        return { deleted: id, archivedTo, eraseAfter };
      } catch (e) {
        if (e instanceof WorkspaceRefusedError) throw httpError(409, e.message);
        throw e;
      }
    },
  );

  // ------------------------------------------------------------------ the routes of a workspace
  /** Task pre-checks per client: each one analyses the workspace's project and may call the AI. */
  const checkAllowed = applicationLimiter(CHECKS_PER_MINUTE, 60_000);
  await app.register(
    async (scope) => {
      // `default` belongs to the first organization: for a person of another one it does not exist.
      scope.addHook('preHandler', async (req) => {
        access.workspace(req, DEFAULT_WORKSPACE);
      });
      await workspaceRoutes(scope, { of: (req) => access.workspace(req, DEFAULT_WORKSPACE), access, connect, checkAllowed, background: inBackground });
    },
    { prefix: '/api' },
  );
  await app.register(
    async (scope) => {
      // Every route here also takes the workspace id; an unknown one is a 404 before the handler runs.
      scope.addHook('onRoute', (route) => {
        const schema = route.schema ?? {};
        // A route without a params schema keeps its other params unchecked, as under /api.
        const params = (schema.params ?? { type: 'object', properties: {} }) as { properties?: object; required?: string[] };
        route.schema = { ...schema, params: { ...params, properties: { ...workspaceParams.properties, ...params.properties }, required: [...new Set(['ws', ...(params.required ?? [])])] } };
      });
      scope.addHook('preHandler', async (req) => {
        access.workspace(req, (req.params as { ws?: string }).ws ?? '');
      });
      await workspaceRoutes(scope, { of: (req) => access.workspace(req, (req.params as { ws: string }).ws), access, connect, checkAllowed, background: inBackground });
    },
    { prefix: '/api/w/:ws' },
  );

  // ------------------------------------------------------------------ accounts (docs/ACCOUNTS-PLAN.md)
  const loginQuery = { type: 'object', properties: { bootstrap: { type: 'string', maxLength: 200 }, invite: { type: 'string', maxLength: 200 } } } as const;
  app.get<{ Querystring: { bootstrap?: string; invite?: string } }>('/api/auth/login', { schema: { hide: true, querystring: loginQuery } }, async (req, reply) => {
    if (!accounts.enabled) throw httpError(404, 'Login is off: CI_AUTH_MODE is not "accounts".');
    // Local walkthrough: no Atlassian; the local login page picks the person (an invitation rides along).
    if (local.enabled) return reply.redirect(`/#/dev/login${req.query.invite ? `?invite=${encodeURIComponent(req.query.invite)}` : ''}`);
    const { url, cookie } = accounts.start({ bootstrap: req.query.bootstrap, invite: req.query.invite });
    reply.header('set-cookie', cookie);
    return reply.redirect(url);
  });

  // Login through the suite's identity service (docs/SUITE-LOGIN-PLAN.md), beside the login with Atlassian.
  app.get('/api/auth/suite/login', { schema: { hide: true } }, async (req, reply) => {
    if (!suiteLogin) throw httpError(404, 'The suite login is off: CI_SUITE_ISSUER is not set (or CI_AUTH_MODE is not "accounts").');
    try {
      const { url, cookie } = await suiteLogin.start();
      reply.header('set-cookie', cookie);
      return reply.redirect(url);
    } catch (e) {
      req.log.warn(`The suite identity service is not reachable: ${(e as Error).message}`);
      return reply.redirect(`/?login_error=${encodeURIComponent('The suite identity service is not reachable. Try again in a moment.')}`);
    }
  });
  const suiteCallbackQuery = { type: 'object', properties: { code: { type: 'string', maxLength: 2000 }, state: { type: 'string', maxLength: 200 }, error: { type: 'string', maxLength: 200 } } } as const;
  app.get<{ Querystring: { code?: string; state?: string; error?: string } }>(SUITE_CALLBACK_PATH, { schema: { hide: true, querystring: suiteCallbackQuery } }, async (req, reply) => {
    if (!suiteLogin) throw httpError(404, 'The suite login is off.');
    reply.header('set-cookie', suiteLogin.loginCookie('', 0));
    try {
      const person = await suiteLogin.complete({ ...req.query, cookieState: cookieValue(req.headers.cookie, SUITE_LOGIN_COOKIE) });
      const { id, created } = await accounts.suiteLogin(person, suiteLogin.cfg.organization);
      for (const org of created) await setUpSuiteOrg(org, person.name);
      reply.header('set-cookie', accounts.sessionCookie(id));
      return reply.redirect('/');
    } catch (e) {
      if (!(e instanceof ConnectError)) req.log.error(e);
      else if (e.cause instanceof Error) req.log.warn(`Suite login refused: ${e.cause.message}`);
      return reply.redirect(`/?login_error=${encodeURIComponent(e instanceof ConnectError ? e.message : 'The login failed. Details are in the server log.')}`);
    }
  });

  /**
   * A suite organization set up by its first admin's login (docs/plan-wielodostepnosc.md, decision 4): its first
   * workspace, in demo mode, audited there and in the first organization.
   */
  async function setUpSuiteOrg(org: Org, actor: string) {
    const at = new Date().toISOString();
    const w = await workspaces.create(newWorkspaceId('demo', org.id), 'Demo', at, org.id);
    const summary = `Organization ${org.name} set up by its first admin's suite login, with workspace ${w.id}`;
    await w.store.audit({ at, kind: 'member', actor, summary });
    await auditInstallation({ at, kind: 'member', actor, summary });
  }

  // The suite's app switcher (di-contract 0.38.0, web components/SuiteSwitcher.tsx): for a person who logged in through
  // the suite, the applications of their session organization's suite alias (CI_SUITE_ORGANIZATION for the first) from the identity
  // service. Anyone else, or the identity service unavailable: `{ apps: null }`, and the page shows no menu.
  app.get('/api/suite/apps', { schema: { summary: 'The suite applications of the logged-in person, for the app switcher' } }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const a = req.account; // the guard already refused a stranger; a token holder is no suite person
    const alias = a && suiteCfg && suiteAliasOf(a.orgId, suiteCfg.organization);
    if (!a || !suiteApps || !suiteCfg || !a.suiteSub || !alias) return { apps: null };
    const list = await suiteApps.forPerson(alias, a.suiteSub);
    if (!list) return { apps: null };
    return { organization: list.organization, current: suiteCfg.clientId, apps: list.applications };
  });

  app.get('/api/auth/me', { schema: { summary: 'The auth mode and the logged-in person with their organization, if any' } }, async (req) => {
    const a = req.account;
    const localInfo = local.enabled ? { local: { offsetDays: Math.round((clock!.offsetMs / 86_400_000) * 10) / 10, now: new Date().toISOString() } } : {};
    if (!a) return { mode: authMode, user: null, suiteLogin: !!suiteLogin, ...localInfo };
    const org = accounts.org(a.orgId);
    const mine = access.workspaces(req);
    return {
      mode: authMode,
      suiteLogin: !!suiteLogin,
      user: { id: a.userId, name: a.name, email: a.email, role: a.role, operator: a.operator },
      org: org ? { id: org.id, name: org.name } : null,
      // The person's organizations with their role in each (decision 3): the interface offers a switch with two or more.
      organizations: accounts.organizationsOf(a.userId),
      // Where the app opens: `default` when the person sees it, else their organization's first workspace.
      home: mine.some((w) => w.id === DEFAULT_WORKSPACE) ? DEFAULT_WORKSPACE : (mine[0]?.id ?? null),
      beta: (() => {
        const e = beta.forOrg(a.orgId);
        return e ? betaView(e, Date.now(), pauseAfterDays) : null;
      })(),
      ...localInfo,
    };
  });

  app.post('/api/auth/logout', { schema: { summary: 'End this session', ...MUTATION } }, async (req, reply) => {
    await accounts.logout(cookieValue(req.headers.cookie, SESSION_COOKIE));
    reply.header('set-cookie', accounts.sessionCookie('', 0));
    return reply.code(204).send();
  });

  const sessionOrgBody = { type: 'object', required: ['organization'], additionalProperties: false, properties: { organization: { type: 'string', minLength: 1, maxLength: 100 } } } as const;
  app.post<{ Body: { organization: string } }>(
    '/api/session/organization',
    { schema: { summary: "Move this session to another of the person's organizations", body: sessionOrgBody, response: errors(403, 422), ...MUTATION } },
    async (req) => {
      const id = cookieValue(req.headers.cookie, SESSION_COOKIE);
      if (!req.account || !id) throw httpError(403, 'Only a person logged in to the application switches organizations.');
      return accounts.switchOrg(id, req.body.organization);
    },
  );

  /** Who acts on the members: the person's role, or Owner for a machine with the admin token. */
  const actorRole = (req: FastifyRequest): Role => req.account?.role ?? 'owner';
  const memberParams = { type: 'object', required: ['id'], properties: { id: { type: 'string', minLength: 1, maxLength: 100 } } } as const;

  app.get('/api/members', { schema: { summary: 'The people of the organization with their roles (Admin)' } }, async (req) => accounts.members(access.organization(req)));

  app.patch<{ Params: { id: string }; Body: { role: Role } }>(
    '/api/members/:id',
    { schema: { summary: "Change a person's role (Admin; only an Owner gives or takes Owner)", params: memberParams, body: { type: 'object', required: ['role'], additionalProperties: false, properties: { role: { type: 'string', enum: ROLES } } }, response: errors(403, 404, 409, 422), ...MUTATION } },
    async (req) => {
      const orgId = access.organization(req);
      const name = await accounts.setRole(actorRole(req), req.params.id, req.body.role, orgId);
      await access.auditOf(orgId).audit({ at: new Date().toISOString(), kind: 'member', ...who(req, null), summary: `${name} is now ${req.body.role}` });
      return accounts.members(orgId).find((m) => m.id === req.params.id);
    },
  );

  app.delete<{ Params: { id: string } }>('/api/members/:id', { schema: { summary: 'Remove a person and end their sessions (Admin)', params: memberParams, response: errors(403, 404, 409), ...MUTATION } }, async (req, reply) => {
    const orgId = access.organization(req);
    const name = await accounts.remove(actorRole(req), req.params.id, orgId);
    await access.auditOf(orgId).audit({ at: new Date().toISOString(), kind: 'member', ...who(req, null), summary: `${name} removed from the organization` });
    return reply.code(204).send();
  });

  const invitationBody = {
    type: 'object',
    required: ['role'],
    additionalProperties: false,
    properties: { role: { type: 'string', enum: ROLES.filter((r) => r !== 'owner') }, email: { type: 'string', maxLength: 200, pattern: '^$|^[^\\s@]+@[^\\s@]+$' } },
  } as const;
  const invitationSummary = (inv: { role: string; email: string }) => `Invitation as ${inv.role}${inv.email ? ` for ${inv.email}` : ''}`;

  app.get('/api/invitations', { schema: { summary: 'Invitations that can still be used (Admin); never their links' } }, async (req) => accounts.openInvitations(access.organization(req)));

  app.post<{ Body: { role: InvitedRole; email?: string } }>(
    '/api/invitations',
    { schema: { summary: 'Create a one-time invitation link, valid 7 days (Admin)', body: invitationBody, response: errors(403, 422), ...MUTATION } },
    async (req, reply) => {
      const { actor, via } = who(req, null);
      const orgId = access.organization(req);
      const inv = await accounts.invite(actor ?? 'admin', req.body.role, req.body.email, orgId);
      await access.auditOf(orgId).audit({ at: new Date().toISOString(), kind: 'member', actor, via, summary: `${invitationSummary(inv)} created` });
      return reply.code(201).send(inv);
    },
  );

  app.delete<{ Params: { id: string } }>('/api/invitations/:id', { schema: { summary: 'Revoke an invitation (Admin)', params: memberParams, response: errors(403, 404), ...MUTATION } }, async (req, reply) => {
    const orgId = access.organization(req);
    const inv = await accounts.revoke(req.params.id, orgId);
    await access.auditOf(orgId).audit({ at: new Date().toISOString(), kind: 'member', ...who(req, null), summary: `${invitationSummary(inv)} revoked` });
    return reply.code(204).send();
  });

  // Step 6 (docs/plan-wielodostepnosc.md): the organization's own tokens for machines (read, criteria); the secret is shown once and kept as a hash.
  const tokenParams = memberParams;
  app.get('/api/tokens', { schema: { summary: "The organization's tokens for machines (Admin); never their secrets" } }, async (req, reply) => {
    if (!accounts.enabled) return reply.code(404).send({ error: 'Organization tokens need accounts' });
    return apiTokens.list(access.organization(req) ?? '');
  });

  app.post<{ Body: { name: string; scope: TokenScope } }>(
    '/api/tokens',
    {
      schema: {
        summary: 'Create an organization token: read (GET of its workspaces) or criteria (GET /api/suite/criteria); the secret is returned once (Admin)',
        body: { type: 'object', required: ['name', 'scope'], additionalProperties: false, properties: { name: { type: 'string', minLength: 1, maxLength: 80 }, scope: { type: 'string', enum: TOKEN_SCOPES } } },
        response: errors(400, 403, 404, 409, 422),
        ...MUTATION,
      },
    },
    async (req, reply) => {
      if (!accounts.enabled) return reply.code(404).send({ error: 'Organization tokens need accounts' });
      const name = req.body.name.trim();
      if (!name) return reply.code(400).send({ error: 'The token needs a name' });
      const orgId = access.organization(req) ?? '';
      const { actor, via } = who(req, null);
      const created = await apiTokens.create(orgId, name, req.body.scope, actor ?? 'admin');
      await access.auditOf(orgId).audit({ at: new Date().toISOString(), kind: 'member', actor, via, summary: `Token "${name}" (${req.body.scope}) created` });
      return reply.code(201).send(created);
    },
  );

  app.delete<{ Params: { id: string } }>('/api/tokens/:id', { schema: { summary: 'Revoke an organization token at once (Admin)', params: tokenParams, response: errors(403, 404), ...MUTATION } }, async (req, reply) => {
    if (!accounts.enabled) return reply.code(404).send({ error: 'Organization tokens need accounts' });
    const orgId = access.organization(req) ?? '';
    const revoked = await apiTokens.revoke(req.params.id, orgId);
    await access.auditOf(orgId).audit({ at: new Date().toISOString(), kind: 'member', ...who(req, null), summary: `Token "${revoked.name}" revoked` });
    return reply.code(204).send();
  });

  // D9: the copy of the suite decisions — at start and every 15 minutes, never holding a response.
  if (suite.enabled) inBackground(suite.refresh());
  const suiteTimer = suite.enabled ? setInterval(() => inBackground(suite.refresh()), 15 * 60_000) : undefined;
  suiteTimer?.unref();
  app.addHook('onClose', async () => {
    if (suiteTimer) clearInterval(suiteTimer);
  });
  app.addHook('onClose', () => settle());

  /** Someone joined through an invitation: audited; the Owner of an invited beta team starts its beta. */
  async function afterJoin(joined: { name: string; role: Role; orgId: string } | undefined) {
    if (!joined) return;
    const at = new Date().toISOString();
    await access.auditOf(joined.orgId).audit({ at, kind: 'member', actor: joined.name, via: 'session', summary: `${joined.name} joined as ${joined.role}` });
    const started = joined.role === 'owner' ? await beta.joined(joined.orgId, joined.name, at) : undefined;
    if (started) {
      await access.auditOf(joined.orgId).audit({ at, kind: 'member', actor: joined.name, via: 'session', summary: `Beta started; it ends on ${started.endsAt!.slice(0, 10)}` });
      // The entry survey's mail goes out now, not at the next hourly run (closing the server waits for it).
      inBackground(betaJob());
    }
  }

  // ------------------------------------------------------------------ local beta walkthrough (docs/BETA-LOCAL.md)
  if (local.enabled) {
    app.log.warn('CI_BETA_LOCAL=1: fake login, in-app mailbox and a movable clock are on. Never use this mode with real people or data.');
    app.get('/api/dev/beta', { schema: { hide: true } }, async () => ({
      people: LOCAL_PEOPLE,
      offsetDays: Math.round((clock!.offsetMs / 86_400_000) * 10) / 10,
      now: new Date().toISOString(),
      mails: localMail ? localMail.mails.length : null,
    }));
    const devLoginBody = {
      type: 'object',
      required: ['name', 'email'],
      additionalProperties: false,
      properties: { name: { type: 'string', minLength: 1, maxLength: 100 }, email: { type: 'string', maxLength: 200, pattern: '^[^\\s@]+@[^\\s@]+$' }, invite: { type: 'string', maxLength: 200 } },
    } as const;
    /** Logs in as any person, by the same rules as a real login (invitation, first Owner, known person). */
    app.post<{ Body: { name: string; email: string; invite?: string } }>('/api/dev/login', { schema: { hide: true, body: devLoginBody } }, async (req, reply) => {
      const email = req.body.email.trim().toLowerCase();
      try {
        const { id, joined } = await accounts.devLogin({ provider: 'atlassian', subject: `local:${email}`, name: req.body.name.trim(), email }, { invite: req.body.invite });
        await afterJoin(joined);
        reply.header('set-cookie', accounts.sessionCookie(id));
        return { ok: true };
      } catch (e) {
        if (e instanceof ConnectError) throw httpError(403, e.message);
        throw e;
      }
    });
    app.get('/api/dev/mails', { schema: { hide: true } }, async () => localMail?.mails ?? []);
    /** Moves the clock forward and runs the beta's job, as the hourly timer would have. */
    app.post<{ Body: { days?: number; hours?: number } }>(
      '/api/dev/clock',
      { schema: { hide: true, body: { type: 'object', additionalProperties: false, properties: { days: { type: 'number', minimum: 0, maximum: 120 }, hours: { type: 'number', minimum: 0, maximum: 72 } } } } },
      async (req) => {
        clock!.forward(((req.body.days ?? 0) * 24 + (req.body.hours ?? 0)) * 3_600_000);
        await betaJob();
        return { offsetDays: Math.round((clock!.offsetMs / 86_400_000) * 10) / 10, now: new Date().toISOString() };
      },
    );
    app.addHook('onClose', async () => clock!.restore());
  }

  /** Accounts mode: the browser comes back from a login (not from connecting a workspace). */
  const loginCallback = async (req: FastifyRequest<{ Querystring: { code?: string; state?: string; error?: string } }>, reply: FastifyReply) => {
    reply.header('set-cookie', accounts.loginCookie('', 0));
    try {
      const { id, joined } = await accounts.complete({ ...req.query, cookieState: cookieValue(req.headers.cookie, LOGIN_COOKIE) });
      await afterJoin(joined);
      reply.header('set-cookie', accounts.sessionCookie(id));
      return reply.redirect('/');
    } catch (e) {
      if (!(e instanceof ConnectError)) req.log.error(e);
      return reply.redirect(`/?login_error=${encodeURIComponent(e instanceof ConnectError ? e.message : 'The login failed. Details are in the server log.')}`);
    }
  };

  /** The browser comes back here from Atlassian, to the workspace that started the flow. Always a redirect to Settings. */
  app.get<{ Querystring: { code?: string; state?: string; error?: string } }>(CALLBACK_PATH, { schema: { hide: true, querystring: oauthCallbackQuery } }, async (req, reply) => {
    if (accounts.enabled && (cookieValue(req.headers.cookie, LOGIN_COOKIE) !== undefined || accounts.issued(req.query.state))) return loginCallback(req, reply);
    reply.header('set-cookie', stateCookie('', connect.publicUrl, 0));
    const w = workspaces.all().find((x) => x.atlassian.issued(req.query.state)) ?? main;
    const back = (q: Record<string, string>) => reply.redirect(`/?${new URLSearchParams(q)}#${workspacePath(w.id)}/settings`);
    try {
      const { site, actor } = await w.atlassian.complete({ ...req.query, cookieState: cookieValue(req.headers.cookie, STATE_COOKIE) });
      await w.store.audit({ at: new Date().toISOString(), kind: 'connection', actor, summary: `Atlassian connected (${site?.name ?? 'no site'})` });
      await track(w, 'source_connected', { source: 'atlassian' }, req.account?.userId).catch(() => undefined);
      return back({ connected: 'atlassian' });
    } catch (e) {
      if (!(e instanceof ConnectError)) req.log.error(e);
      return back({ connect_error: e instanceof ConnectError ? e.message : 'Connecting Atlassian failed. Details are in the server log.' });
    }
  });

  // ------------------------------------------------------------------ organizations, for the operator
  /** Only an operator of the installation (CI_OPERATOR_EMAILS) or a machine with the admin token. */
  const requireOperator = (req: FastifyRequest) => {
    if (!accounts.enabled) throw httpError(404, 'Organizations exist only when people log in (CI_AUTH_MODE=accounts).');
    if (req.principal !== 'admin_token' && !req.account?.operator) throw httpError(403, 'Only an operator of this installation (CI_OPERATOR_EMAILS) may do this.');
  };

  app.get('/api/orgs', { schema: { summary: 'Every organization with its workspaces and people (operator)' } }, async (req) => {
    requireOperator(req);
    return accounts.allOrgs().map((o) => ({
      ...o,
      home: o.id === accounts.homeOrgId,
      workspaces: access.workspacesOf(o.id).map(({ id, name }) => ({ id, name })),
      members: accounts.members(o.id).length,
      invitations: accounts.openInvitations(o.id).length,
    }));
  });

  // ------------------------------------------------------------------ the platform's AI and its limits (T4)
  /**
   * With accounts, an operator (CI_OPERATOR_EMAILS) or the admin token. Without them the installation is one
   * organization: whoever may read sees the limits, and a change needs the admin token (or this machine without one).
   */
  const requirePlatformOperator = (req: FastifyRequest, change = false) => {
    if (accounts.enabled ? req.principal === 'admin_token' || req.account?.operator : !change || req.principal === 'admin_token' || req.principal === 'loopback') return;
    throw httpError(403, 'Only an operator of this installation (CI_OPERATOR_EMAILS) may do this.');
  };
  const noPlatformAi = () => httpError(404, 'Workspaces choose their own AI here: set CI_AI_PROVIDER for the platform\'s AI and its limits (docs/AI-PLATFORM.md).');

  app.get('/api/ai-budget', { schema: { summary: "The platform's AI and every workspace's spend this month against its limit (operator)", response: errors(403, 404) } }, async (req) => {
    requirePlatformOperator(req);
    if (!aiPlatform || !aiBudget) throw noPlatformAi();
    const ws = new Map(workspaces.all().map((w) => [w.id, w]));
    return {
      provider: aiPlatform.provider.provider,
      model: aiPlatform.provider.model,
      ...(aiPlatform.defaultLimitUsd !== undefined && { defaultLimitUsd: aiPlatform.defaultLimitUsd }),
      workspaces: aiBudget.all([...ws.keys()]).map((b) => {
        const w = ws.get(b.workspace);
        const org = w && access.organizationOf(w);
        return { ...b, name: w?.name ?? b.workspace, ...(org && { orgId: org, orgName: accounts.allOrgs().find((o) => o.id === org)?.name }), ...(!w && { removed: true }) };
      }),
    };
  });

  const aiLimitBody = {
    type: 'object',
    required: ['limitUsd'],
    additionalProperties: false,
    properties: {
      // A number of dollars; null = no limit; "default" = back to CI_AI_MONTHLY_LIMIT_USD.
      limitUsd: { anyOf: [{ type: 'number', minimum: 0, maximum: 100000 }, { type: 'null' }, { type: 'string', enum: ['default'] }] },
    },
  } as const;

  app.put<{ Params: { ws: string }; Body: { limitUsd: number | null | 'default' } }>(
    '/api/ai-budget/:ws',
    { schema: { summary: "Change a workspace's monthly AI limit; it applies to the next call (operator)", params: workspaceParams, body: aiLimitBody, response: errors(403, 404, 422), ...MUTATION } },
    async (req) => {
      requirePlatformOperator(req, true);
      if (!aiPlatform || !aiBudget) throw noPlatformAi();
      const w = workspaces.get(req.params.ws);
      if (!w) throw httpError(404, `No workspace ${req.params.ws}`);
      const before = aiBudget.status(w.id);
      const limit = req.body.limitUsd === 'default' ? undefined : req.body.limitUsd;
      await aiBudget.setLimit(w.id, limit);
      const after = aiBudget.status(w.id);
      const shown = (s: typeof after) => (s.limitUsd === undefined ? 'no limit' : `$${s.limitUsd.toFixed(2)}`);
      await w.store.audit({ at: new Date().toISOString(), kind: 'settings', ...who(req), summary: `Monthly AI limit changed by the operator: ${shown(before)} → ${shown(after)}${after.custom ? '' : ' (the default)'}` });
      return after;
    },
  );

  // ------------------------------------------------------------------ erasing data (T7, docs/DATA-DELETION.md)
  /** What was erased, for the operator's record: names and counts, never a person's data. */
  const recordErasure = (entry: Record<string, unknown>) => platform.append('erasures', entry);

  app.get('/api/workspaces-deleted', { schema: { summary: `Deleted workspaces that can still be restored before they are erased (${ERASE_AFTER_DAYS} days; operator)`, response: errors(403) } }, async (req) => {
    requirePlatformOperator(req);
    return workspaces.deleted();
  });

  const archivedBody = { type: 'object', required: ['archivedAs'], additionalProperties: false, properties: { archivedAs: { type: 'string', minLength: 1, maxLength: 200 } } } as const;

  app.post<{ Body: { archivedAs: string } }>(
    '/api/workspaces-deleted/restore',
    { schema: { summary: 'Restore a deleted workspace under its id; its Atlassian connection has to be made again (operator)', body: archivedBody, response: errors(403, 404, 409, 422), ...MUTATION } },
    async (req) => {
      requirePlatformOperator(req, true);
      try {
        const at = new Date().toISOString();
        const w = await workspaces.restore(req.body.archivedAs, at);
        await access.auditOf(access.organizationOf(w)).audit({ at, kind: 'workspace', ...who(req), summary: `Workspace ${w.id} restored by the operator` });
        return { id: w.id, name: w.name };
      } catch (e) {
        if (e instanceof WorkspaceRefusedError) throw httpError(404, e.message);
        if (e instanceof WorkspaceExistsError) throw httpError(409, e.message);
        throw e;
      }
    },
  );

  /** Erases a deleted workspace's data and what the platform keeps about it (AI spend, usage notes). */
  const eraseDeleted = async (archivedAs: string, at: string, by: string, reason: 'operator' | 'expired') => {
    const d = await workspaces.erase(archivedAs);
    // The id may already belong to a new workspace (of another organization): its data stays (T9).
    if (!workspaces.get(d.id)) {
      await aiBudget?.forget(d.id);
      await platform.remove(`usage-seen-${d.id}.json`);
    }
    await recordErasure({ at, kind: 'workspace_erased', workspace: d.id, deletedAt: d.deletedAt, reason, by });
    return d;
  };

  app.post<{ Body: { archivedAs: string } }>(
    '/api/workspaces-deleted/erase',
    { schema: { summary: 'Erase a deleted workspace for good now, before its date (operator)', body: archivedBody, response: errors(403, 404, 422), ...MUTATION } },
    async (req) => {
      requirePlatformOperator(req, true);
      try {
        const d = await eraseDeleted(req.body.archivedAs, new Date().toISOString(), actorOf(req) ?? 'operator', 'operator');
        return { erased: d.id };
      } catch (e) {
        if (e instanceof WorkspaceRefusedError) throw httpError(404, e.message);
        throw e;
      }
    },
  );

  const eraseOrgBody = {
    type: 'object',
    required: ['confirm'],
    additionalProperties: false,
    properties: { confirm: { type: 'string', maxLength: 100 }, dryRun: { type: 'boolean', description: 'Only count what would be erased; nothing changes and nothing is recorded' } },
  } as const;

  app.post<{ Params: { id: string }; Body: { confirm: string; dryRun?: boolean } }>(
    '/api/orgs/:id/erase',
    {
      schema: {
        summary: "Erase an organization for good on its request: workspaces, Atlassian connections, people, invitations, usage events, AI spend, beta application and survey answers (operator; the organization's name typed back)",
        params: { type: 'object', required: ['id'], properties: { id: { type: 'string', maxLength: 100 } } },
        body: eraseOrgBody,
        response: errors(400, 403, 404, 409, 422),
        ...MUTATION,
      },
    },
    async (req) => {
      requireOperator(req);
      const org = accounts.allOrgs().find((o) => o.id === req.params.id);
      if (!org) throw httpError(404, 'No such organization.');
      if (org.id === accounts.homeOrgId) throw httpError(409, 'The first organization cannot be erased.');
      if (req.body.confirm !== org.name) throw httpError(400, `Type the organization's name (${org.name}) in confirm to erase it.`);
      if (req.body.dryRun) {
        // The same parts as below, counted: the operator's command (src/erase-org-cli.ts) shows them before erasing.
        const live = access.workspacesOf(org.id).length;
        const archived = (await workspaces.deleted()).filter((d) => d.orgId === org.id).length;
        const people = accounts.eraseOrgCounts(org.id);
        const enrollment = await beta.countOrg(org.id);
        return { wouldErase: org.name, workspaces: live + archived, people: people.people, invitations: people.invitations, usageEvents: await usage.countOrg(org.id), surveyAnswers: enrollment.answers, betaEnrollments: enrollment.enrollments };
      }
      const at = new Date().toISOString();
      const by = actorOf(req) ?? 'operator';
      const live = access.workspacesOf(org.id);
      for (const w of live) await workspaces.remove(w.id, at);
      const archived = (await workspaces.deleted()).filter((d) => d.orgId === org.id);
      for (const d of archived) await eraseDeleted(d.archivedAs, at, by, 'operator');
      const events = await usage.eraseOrg(org.id, archived.map((d) => d.id));
      const enrollment = await beta.eraseOrg(org.id);
      await apiTokens.eraseOrg(org.id);
      const people = await accounts.eraseOrg(org.id);
      const summary = { workspaces: archived.length, people: people.people, invitations: people.invitations, usageEvents: events, surveyAnswers: enrollment.answers, betaEnrollments: enrollment.enrollments };
      await recordErasure({ at, kind: 'org_erased', org: org.name, by, ...summary });
      return { erased: org.name, ...summary };
    },
  );

  app.get('/api/erasures', { schema: { summary: 'What was erased and when: names and counts only (operator)', response: errors(403) } }, async (req) => {
    requirePlatformOperator(req);
    return (await platform.tail('erasures', 1000)).reverse();
  });

  const orgBody = {
    type: 'object',
    required: ['name', 'workspace', 'ownerEmail'],
    additionalProperties: false,
    properties: {
      name: { type: 'string', minLength: 1, maxLength: 100 },
      workspace: { type: 'object', required: ['id'], additionalProperties: false, properties: { id: { type: 'string', pattern: NEW_WORKSPACE_ID_PATTERN }, name: { type: 'string', maxLength: 100 } } },
      ownerEmail: { type: 'string', maxLength: 200, pattern: '^[^\\s@]+@[^\\s@]+$' },
    },
  } as const;

  /** A new organization with its first workspace and a one-time invitation for its Owner (the link is shown once). */
  app.post<{ Body: { name: string; workspace: { id: string; name?: string }; ownerEmail: string } }>(
    '/api/orgs',
    { schema: { summary: 'Open an organization: its first workspace and an invitation for its Owner (operator)', body: orgBody, response: errors(403, 404, 409, 422), ...MUTATION } },
    async (req, reply) => {
      requireOperator(req);
      return reply.code(201).send(await openOrg(req, req.body));
    },
  );

  /** Opens an organization with its first workspace and an Owner invitation; audited there and in the first organization. */
  async function openOrg(req: FastifyRequest, o: { name: string; workspace: { id: string; name?: string }; ownerEmail: string }) {
    const { actor, via } = who(req, null);
    if (o.workspace.id === DEFAULT_WORKSPACE) throw httpError(409, `Workspace ${DEFAULT_WORKSPACE} already exists`);
    const org = await accounts.createOrg(o.name);
    const at = new Date().toISOString();
    const w = await workspaces.create(newWorkspaceId(o.workspace.id, org.id), o.workspace.name ?? o.name, at, org.id);
    const invitation = await accounts.invite(actor ?? 'operator', 'owner', o.ownerEmail, org.id);
    const summary = `Organization ${org.name} opened with workspace ${w.id}`;
    await w.store.audit({ at, kind: 'member', actor, via, summary: `${summary}; Owner invitation for ${invitation.email}` });
    // The first organization's record keeps no e-mail of another one: erasing that organization must leave none (T7).
    await auditInstallation({ at, kind: 'member', actor, via, summary: `${summary}; Owner invited` });
    return { org, workspace: { id: w.id, name: w.name }, invitation };
  }

  // ------------------------------------------------------------------ closed beta (docs/BETA-ENROLLMENT-PLAN.md)
  const betaOff = () => httpError(404, 'The beta needs people to log in (CI_AUTH_MODE=accounts).');
  app.get('/api/beta', { schema: { summary: 'Whether teams may apply for the beta, and for how long it runs (public)' } }, async () => {
    if (!accounts.enabled) throw betaOff();
    return { open: beta.cfg.open, weeks: beta.cfg.weeks };
  });

  const text = (max: number) => ({ type: 'string', minLength: 1, maxLength: max, pattern: '\\S' }) as const;
  const applicationBody = {
    type: 'object',
    required: ['org', 'team', 'contactName', 'contactEmail', 'writers', 'builders', 'sources', 'realData', 'consents'],
    additionalProperties: false,
    properties: {
      org: text(100),
      team: text(100),
      contactName: text(100),
      contactEmail: { type: 'string', maxLength: 200, pattern: '^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$' },
      contactRole: { type: 'string', maxLength: 100 },
      writers: { type: 'integer', minimum: 0, maximum: 1000 },
      builders: { type: 'integer', minimum: 0, maximum: 1000 },
      sources: { type: 'array', minItems: 1, maxItems: BETA_SOURCES.length, uniqueItems: true, items: { type: 'string', enum: BETA_SOURCES } },
      realData: { type: 'string', enum: BETA_REAL_DATA },
      reference: { type: 'string', enum: BETA_REFERENCE },
      consents: {
        type: 'object',
        required: ['terms', 'measurement', 'surveys'],
        additionalProperties: false,
        properties: { terms: { const: true }, measurement: { const: true }, surveys: { const: true } },
      },
      // Left empty by people; a bot that fills every field is answered the same and nothing is stored.
      website: { type: 'string', maxLength: 200 },
    },
  } as const;
  const allowApplication = applicationLimiter();

  /** The public application form. The answer is the same whether or not something was stored. */
  app.post<{ Body: BetaApplication & { consents: object; website?: string } }>(
    '/api/beta/apply',
    { schema: { summary: 'Apply for the closed beta (public; all three consents required)', body: applicationBody, response: errors(404, 410, 422, 429, 503) } },
    async (req, reply) => {
      if (!accounts.enabled) throw betaOff();
      if (!beta.cfg.open) throw httpError(410, 'Applications for the beta are closed.');
      if (!allowApplication(req.ip, Date.now())) throw httpError(429, 'Too many applications from this address. Please try again in an hour.', { 'retry-after': '3600' });
      const { consents: _c, website, ...application } = req.body;
      if (!website) {
        const at = new Date().toISOString();
        if (betaConfirm) {
          // F5: first the contact confirms the address; only then the operator hears of it.
          const r = await beta.request({ ...application, sources: [...application.sources] }, at);
          if (r.token) mailNow(betaMails.confirm(application.contactEmail.trim(), `${connect.publicUrl}/#/beta/confirm/${r.token}`, CONFIRM_HOURS));
        } else await applicationStored(await beta.apply({ ...application, sources: [...application.sources] }, at));
      }
      return reply.code(202).send({ received: true, confirm: betaConfirm });
    },
  );

  /** A confirmed application: audited, a receipt to the contact, a note to the operators. */
  const applicationStored = async (r: { enrollment?: BetaEnrollment }) => {
    if (!r.enrollment) return;
    const { org, team } = r.enrollment.application;
    await auditInstallation({ at: r.enrollment.appliedAt, kind: 'member', actor: 'beta form', summary: `Beta application from ${org} (${team})` });
    mailNow(betaMails.applied(r.enrollment));
    if (operatorEmails.length) mailNow(betaMails.newApplication(r.enrollment, operatorEmails, connect.publicUrl));
  };

  app.post<{ Body: { token: string } }>(
    '/api/beta/confirm',
    { schema: { summary: 'Confirm a beta application from the link in its mail (public)', body: { type: 'object', required: ['token'], additionalProperties: false, properties: { token: { type: 'string', minLength: 10, maxLength: 100 } } }, response: errors(404, 422) } },
    async (req) => {
      if (!accounts.enabled) throw betaOff();
      await applicationStored(await beta.confirm(req.body.token, new Date().toISOString()));
      return { confirmed: true };
    },
  );

  app.get('/api/beta/enrollments', { schema: { summary: 'Beta applications and enrollments with their surveys, newest first (operator)' } }, async (req) => {
    requireOperator(req);
    const now = Date.now();
    return beta.enrollments().map((e) => ({ ...e, ...betaView(e, now, pauseAfterDays), surveySlots: surveyStates(e, now) }));
  });

  // ------------------------------------------------------------------ beta surveys (docs/BETA-SURVEYS.md)
  const enrollmentParams = { type: 'object', required: ['id'], properties: { id: { type: 'string', minLength: 1, maxLength: 100 } } } as const;
  /** The beta of the person's organization, or 404: surveys are for the people of a beta team. */
  const betaOfPerson = (req: FastifyRequest) => {
    if (!accounts.enabled) throw betaOff();
    const e = req.account && beta.forOrg(req.account.orgId);
    if (!e || !e.startedAt) throw httpError(404, 'Your organization does not take part in the beta.');
    return e;
  };

  /** Every survey with its questions, for the operator to read (and click through) before teams answer them. */
  app.get('/api/beta/survey-definitions', { schema: { summary: 'The beta surveys with their questions (operator)' } }, async (req) => {
    requireOperator(req);
    return (['entry', 'biweekly', 'exit'] as const).map((kind) => SURVEYS[kind]);
  });

  app.get('/api/beta/surveys', { schema: { summary: "The surveys of the person's beta team; open ones with their questions" } }, async (req) => {
    const e = betaOfPerson(req);
    return surveyStates(e, Date.now(), req.account!.userId).map((x) => {
      const def = SURVEYS[x.kind];
      return { ...x, title: def.title, minutes: def.minutes, ...(x.state !== 'upcoming' && !x.mine && { version: def.version, questions: def.questions }) };
    });
  });

  const surveyParams = { type: 'object', required: ['id'], properties: { id: { type: 'string', pattern: '^(entry|exit|biweekly-[0-9]{1,2})$' } } } as const;
  const answersBody = {
    type: 'object',
    required: ['answers'],
    additionalProperties: false,
    properties: {
      answers: {
        type: 'object',
        maxProperties: 40,
        additionalProperties: { anyOf: [{ type: 'string', maxLength: 2000 }, { type: 'number' }, { type: 'array', maxItems: 20, items: { type: 'string', maxLength: 100 } }] },
      },
    },
  } as const;

  /** One person's answers; the questions are checked against the survey's definition (422 lists every problem). */
  app.post<{ Params: { id: string }; Body: { answers: Record<string, unknown> } }>(
    '/api/beta/surveys/:id/answers',
    { schema: { summary: 'Answer an open survey of your beta team (once per person)', params: surveyParams, body: answersBody, response: errors(404, 409, 422), ...MUTATION } },
    async (req, reply) => {
      const e = betaOfPerson(req);
      const at = new Date().toISOString();
      const saved = await beta.answer(e.id, req.params.id, { userId: req.account!.userId, name: req.account!.name }, req.body.answers, at);
      await access.auditOf(e.orgId).audit({ at, kind: 'member', actor: req.account!.name, via: 'session', summary: `${SURVEYS[saved.kind].title} answered (${saved.survey})` });
      return reply.code(201).send({ survey: saved.survey, at: saved.at, beta: betaView(beta.forOrg(e.orgId!)!, Date.now(), pauseAfterDays) });
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/beta/enrollments/:id/answers',
    { schema: { summary: "Every survey answer of a beta team, oldest first (operator)", params: enrollmentParams, response: errors(403, 404) } },
    async (req) => {
      requireOperator(req);
      if (!beta.enrollments().some((e) => e.id === req.params.id)) throw httpError(404, 'No such application.');
      return beta.answersOf(req.params.id);
    },
  );

  const approveBody = {
    type: 'object',
    required: ['workspace'],
    additionalProperties: false,
    properties: { workspace: orgBody.properties.workspace, orgName: { type: 'string', minLength: 1, maxLength: 100 } },
  } as const;

  /** Approving opens the team's organization and workspace and returns the Owner's invitation link (shown once). */
  app.post<{ Params: { id: string }; Body: { workspace: { id: string; name?: string }; orgName?: string } }>(
    '/api/beta/enrollments/:id/approve',
    { schema: { summary: "Approve an application: the team's organization, workspace and Owner invitation (operator)", params: enrollmentParams, body: approveBody, response: errors(403, 404, 409, 422), ...MUTATION } },
    async (req, reply) => {
      requireOperator(req);
      const e = beta.check(req.params.id, ['applied']);
      const opened = await openOrg(req, { name: req.body.orgName ?? e.application.org, workspace: { id: req.body.workspace.id, name: req.body.workspace.name ?? e.application.team }, ownerEmail: e.application.contactEmail });
      const { actor, via } = who(req, null);
      const at = new Date().toISOString();
      const enrollment = await beta.approve(e.id, { orgId: opened.org.id, workspace: opened.workspace.id, invitationId: opened.invitation.id, by: actor ?? 'operator', at });
      await auditInstallation({ at, kind: 'member', actor, via, summary: `Beta application from ${e.application.org} approved` });
      mailNow(betaMails.invited(enrollment, opened.invitation.link, beta.cfg.weeks));
      return reply.code(201).send({ enrollment, ...opened });
    },
  );

  app.post<{ Params: { id: string }; Body: { note?: string } | null }>(
    '/api/beta/enrollments/:id/reject',
    {
      schema: {
        summary: 'Reject an application (operator); the note stays with it, the team is not told here',
        params: enrollmentParams,
        body: { type: ['object', 'null'], additionalProperties: false, properties: { note: { type: 'string', maxLength: 500 } } },
        response: errors(403, 404, 409, 422),
        ...MUTATION,
      },
    },
    async (req) => {
      requireOperator(req);
      const { actor, via } = who(req, null);
      const at = new Date().toISOString();
      const e = await beta.reject(req.params.id, { by: actor ?? 'operator', at, note: req.body?.note?.trim() || undefined });
      await auditInstallation({ at, kind: 'member', actor, via, summary: `Beta application from ${e.application.org} rejected` });
      return e;
    },
  );

  /** A new Owner invitation for a team that has not joined yet; the old link stops working. */
  app.post<{ Params: { id: string } }>(
    '/api/beta/enrollments/:id/reinvite',
    { schema: { summary: 'Send the Owner invitation again; the previous link stops working (operator)', params: enrollmentParams, response: errors(403, 404, 409), ...MUTATION } },
    async (req) => {
      requireOperator(req);
      const e = beta.check(req.params.id, ['invited']);
      const { actor, via } = who(req, null);
      await accounts.revoke(e.invitationId!, e.orgId).catch(() => undefined);
      const invitation = await accounts.invite(actor ?? 'operator', 'owner', e.application.contactEmail, e.orgId);
      const at = new Date().toISOString();
      const enrollment = await beta.reinvite(e.id, { invitationId: invitation.id, by: actor ?? 'operator', at });
      await auditInstallation({ at, kind: 'member', actor, via, summary: `Beta invitation for ${e.application.org} sent again` });
      mailNow(betaMails.invited(enrollment, invitation.link, beta.cfg.weeks));
      return { enrollment, invitation };
    },
  );

  const daysBody = (max: number) =>
    ({ type: 'object', required: ['days'], additionalProperties: false, properties: { days: { type: 'integer', minimum: 1, maximum: max }, reason: { type: 'string', maxLength: 300 } } }) as const;

  /** Moves the end of a team's beta; a team that ended comes back while the new end is ahead. */
  app.post<{ Params: { id: string }; Body: { days: number; reason?: string } }>(
    '/api/beta/enrollments/:id/extend',
    { schema: { summary: "Move the end of a team's beta by some days (operator)", params: enrollmentParams, body: daysBody(60), response: errors(403, 404, 409, 422), ...MUTATION } },
    async (req) => {
      requireOperator(req);
      const { actor, via } = who(req, null);
      const at = new Date().toISOString();
      const e = await beta.extend(req.params.id, { days: req.body.days, by: actor ?? 'operator', at, reason: req.body.reason?.trim() || undefined });
      await auditInstallation({ at, kind: 'member', actor, via, summary: `Beta of ${e.application.org} extended to ${e.endsAt!.slice(0, 10)}` });
      await betaJob();
      return { ...beta.forOrg(e.orgId!)!, ...betaView(beta.forOrg(e.orgId!)!, Date.now(), pauseAfterDays) };
    },
  );

  /** Holds off the pause for some days (holiday, a change in the team); a paused team resumes at once. */
  app.post<{ Params: { id: string }; Body: { days: number; reason?: string } }>(
    '/api/beta/enrollments/:id/grace',
    { schema: { summary: 'Hold off the pause of a team for some days (operator)', params: enrollmentParams, body: daysBody(30), response: errors(403, 404, 409, 422), ...MUTATION } },
    async (req) => {
      requireOperator(req);
      const { actor, via } = who(req, null);
      const at = new Date().toISOString();
      const e = await beta.grace(req.params.id, { days: req.body.days, by: actor ?? 'operator', at, reason: req.body.reason?.trim() || undefined });
      await auditInstallation({ at, kind: 'member', actor, via, summary: `Beta of ${e.application.org}: no pause before ${e.graceUntil!.slice(0, 10)}` });
      await betaJob();
      return { ...beta.forOrg(e.orgId!)!, ...betaView(beta.forOrg(e.orgId!)!, Date.now(), pauseAfterDays) };
    },
  );

  /** The beta's job (docs/BETA-ENROLLMENT-PLAN.md): every hour, and right after an operator's change. */
  const betaJob = (now = Date.now()) =>
    accounts.enabled
      ? runBetaJob(
          {
            beta,
            mailer,
            operatorEmails,
            publicUrl: connect.publicUrl,
            pauseAfterDays,
            workspacesOf: (orgId) => access.workspacesOf(orgId),
            audit: async (orgId, summary, at) => access.auditOf(orgId).audit({ at, kind: 'member', actor: 'beta job', summary }),
            log: (o, msg) => app.log.warn(o, msg),
          },
          now,
        )
      : Promise.resolve();
  const jobFailed = (job: string) => (e: unknown) => {
    app.log.error(e);
    alert('job_failed', job, { error: e instanceof Error ? e.name : 'error' });
  };
  const betaTimer = accounts.enabled && process.env.CI_BETA_JOB !== 'off' && process.env.CI_DISABLE_SCHEDULE !== 'true' ? setInterval(() => void betaJob().catch(jobFailed('beta job')), 3_600_000) : undefined;
  betaTimer?.unref();
  if (betaTimer) void betaJob().catch(jobFailed('beta job'));
  // Deleted workspaces past their date are erased for good, hourly and once at start (T7).
  const purge = async () => {
    // Applications nobody confirmed within the link's lifetime are dropped (F5).
    await beta.dropUnconfirmed(new Date().toISOString());
    for (const d of await workspaces.purge(new Date())) {
      if (!workspaces.get(d.id)) {
        await aiBudget?.forget(d.id);
        await platform.remove(`usage-seen-${d.id}.json`);
      }
      await recordErasure({ at: new Date().toISOString(), kind: 'workspace_erased', workspace: d.id, deletedAt: d.deletedAt, reason: 'expired', by: 'system' });
      app.log.info({ workspace: d.id }, 'deleted workspace erased for good');
    }
  };
  // The hourly run also calls the heartbeat: when it stops coming, the dead-man's switch alerts (T6).
  const hourly = () =>
    purge().then(
      () => heartbeat(process.env.CI_HEARTBEAT_URL, (o, msg) => app.log.warn(o, msg)),
      jobFailed('erasing deleted workspaces'),
    );
  const purgeTimer = process.env.CI_DISABLE_SCHEDULE !== 'true' ? setInterval(() => void hourly(), 3_600_000) : undefined;
  purgeTimer?.unref();
  void hourly();
  app.addHook('onClose', async () => {
    if (purgeTimer) clearInterval(purgeTimer);
    if (betaTimer) clearInterval(betaTimer);
    if (usageTimer) clearInterval(usageTimer);
    await usage.idle();
  });

  // ------------------------------------------------------------------ usage of the beta teams (T8)
  app.get<{ Params: { id: string } }>(
    '/api/beta/enrollments/:id/usage',
    { schema: { summary: "A beta team's usage measures, week by week (operator)", params: enrollmentParams, response: errors(403, 404) } },
    async (req) => {
      requireOperator(req);
      const e = beta.enrollments().find((x) => x.id === req.params.id);
      if (!e) throw httpError(404, 'No such application.');
      if (!e.startedAt || !e.orgId) return { measurement: false, report: null };
      return { measurement: e.measurement !== false, report: usageReport(await usage.eventsOf(e.orgId), e.startedAt, Date.now()) };
    },
  );

  /** The team's Admin switches usage measurement off or on again; the consent from the form starts it on. */
  app.put<{ Body: { on: boolean } }>(
    '/api/beta/measurement',
    { schema: { summary: "Switch your beta team's usage measurement on or off (Admin)", body: { type: 'object', required: ['on'], additionalProperties: false, properties: { on: { type: 'boolean' } } }, response: errors(403, 404, 422), ...MUTATION } },
    async (req) => {
      if (!req.account) throw httpError(404, 'Your organization does not take part in the beta.');
      const at = new Date().toISOString();
      const e = await beta.setMeasurement(req.account.orgId, req.body.on, { by: req.account.name, at });
      await access.auditOf(e.orgId).audit({ at, kind: 'settings', actor: req.account.name, via: 'session', summary: `Beta usage measurement switched ${req.body.on ? 'on' : 'off'}` });
      return { measurement: e.measurement !== false };
    },
  );

  // ------------------------------------------------------------------ pdi (F4, docs/PDI-F4-PLAN.md), across workspaces
  app.get('/api/pdi', async (req) => pdiFor(req).link.status());

  /** D9 (docs/PDI-D9-PLAN.md): decisions taken elsewhere in the suite, from the copy of pdi's index. */
  app.get<{ Querystring: { change?: string; q?: string } }>('/api/suite-decisions', { schema: { summary: 'Suite decisions of a change or matching words', querystring: suiteDecisionsQuery, response: errors(404, 422) } }, async (req) => {
    requirePdiVisible(req);
    return suite.find({ change: req.query.change, q: req.query.q });
  });
  app.post('/api/suite-decisions/refresh', { schema: { summary: 'Refresh the copy of the suite decisions from pdi', response: errors(404, 409, 422), ...MUTATION } }, async (req) => {
    requirePdiVisible(req);
    if (!suite.enabled) throw httpError(409, 'The copy of the suite decisions is not configured (CI_PDI_URL or CI_SUITE_DECISIONS_CMD).');
    await suite.refresh();
    return suite.status();
  });

  /** The pdi changes (stories labelled `change:CHG-n`) of all workspaces with their readiness and the last request for approval. */
  app.get('/api/changes', async (req) => {
    const { link, orgId } = pdiFor(req);
    const [parts, state] = await Promise.all([changeParts(orgId), link.store.pdiState()]);
    /** Where each story of a change is: the workspace whose part of the change lists it. */
    const workspacesOf = (change: string) => Object.fromEntries(parts.flatMap((p) => (p.changes.find((c) => c.change === change)?.items ?? []).map((k) => [k, p.w.id])));
    return {
      pdi: link.enabled,
      changes: mergeChangeReadiness(parts.map((p) => p.changes)).map((c) => ({ ...c, workspaces: workspacesOf(c.change), ...(state.requested?.[c.change] && { requested: state.requested[c.change] }) })),
    };
  });

  /** F4: ask pdi to decide "Approve for implementation" for a change that is not ready (`gate.requested`). */
  app.post<{ Params: { change: string }; Body: { by?: string; note?: string } | null }>(
    '/api/changes/:change/request-approval',
    { schema: { summary: 'Ask pdi to decide the approval of a change that is not ready', params: changeParams, body: approvalRequestBody, response: errors(404, 409, 422), ...MUTATION } },
    async (req) => {
      const { link, orgId } = pdiFor(req);
      if (!link.enabled) throw httpError(409, 'The pdi link is not configured (PDI_EVENTS_URL and PDI_SIGNING_SECRET).');
      const parts = await changeParts(orgId);
      const change = mergeChangeReadiness(parts.map((p) => p.changes)).find((c) => c.change === req.params.change);
      if (!change) throw httpError(404, `No stories labelled with change ${req.params.change}`);
      if (change.readiness === 'ready') throw httpError(409, `${change.change} is ready: pdi already has it as "Approve for implementation".`);
      const by = who(req, req.body);
      const stories = parts.flatMap((p) => p.changes.filter((c) => c.change === change.change).flatMap((c) => c.items.map((k) => p.result.items.find((i) => i.key === k)!).filter(Boolean)));
      const first = parts.find((p) => p.changes.some((c) => c.change === change.change));
      const event = await link.requestApproval({ change, stories, requestedBy: by.actor, note: req.body?.note, workspace: first?.w.id });
      await access.auditOf(orgId).audit({ at: event.occurred_at, kind: 'pdi', ...by, summary: `Asked pdi to approve ${change.change} for implementation (${change.readiness})` });
      void link.deliver().catch((e) => app.log.error(e));
      return { event };
    },
  );

  /**
   * gate.decided from pdi. Outside the admin-token guard like the other webhooks, but signed: the raw body is needed
   * for the HMAC, so this route parses JSON itself. Without PDI_SIGNING_SECRET the route does not exist (404).
   */
  /** The organization a signed event from pdi is for, with its link; undefined for one this receiver does not take. */
  const receiverOf = (parsed: unknown): { link: PdiLink; orgId: string | undefined } | undefined => {
    const home = { link: pdi, orgId: accounts.enabled ? accounts.homeOrgId : undefined };
    if (!parsed || typeof parsed !== 'object' || !('organization' in parsed)) return home;
    const alias = (parsed as { organization: unknown }).organization;
    if (typeof alias !== 'string' || !PDI_ORGANIZATION.test(alias)) return undefined;
    if (!accounts.enabled) return alias === suiteCfg?.organization ? home : undefined;
    const org = accounts.allOrgs().find((o) => o.suite === alias);
    if (!org) return undefined;
    const link = pdiOf(org.id);
    return link && { link, orgId: org.id };
  };
  await app.register(async (scope) => {
    scope.addContentTypeParser('application/json', { parseAs: 'string', bodyLimit: 64 * 1024 }, (_req, body, done) => done(null, body));
    scope.post('/api/webhooks/pdi', { schema: { hide: true } }, async (req, reply) => {
      if (!pdi.secret) return notFound(req, reply);
      const raw = typeof req.body === 'string' ? req.body : '';
      const header = (name: string) => (typeof req.headers[name] === 'string' ? (req.headers[name] as string) : undefined);
      const problemWithSignature = pdiSignatureProblem(pdi.secret, header('x-pdi-timestamp'), raw, header('x-pdi-signature'), pdi.now());
      if (problemWithSignature) throw httpError(401, problemWithSignature);
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw httpError(400, 'The body is not valid JSON');
      }
      // Step 9 (pdi contract 0.44.0): the signed `organization` names whose change it is; without it, the first
      // organization's. One that is not an organization of the suite here, or has no pdi link, gets the same 403 with
      // nothing stored, and the answer names no organization.
      const target = receiverOf(parsed);
      if (!target) throw httpError(403, 'This receiver does not take events of that organization.');
      const { link, orgId } = target;
      const event = parseGateDecided(parsed);
      if (typeof event === 'string') throw httpError(400, event);
      if (header('x-pdi-event') !== 'gate.decided') throw httpError(400, 'X-PDI-Event does not match the event type');
      if (!(await link.firstTime(event.id))) return { duplicate: true, approved: [], skipped: [] };
      const at = pdi.now().toISOString();
      const auditStore = orgId === undefined || orgId === accounts.homeOrgId ? main.store : access.auditOf(orgId);
      if (event.gate !== APPROVE_GATE || event.outcome !== 'approved') {
        await auditStore.audit({ at, kind: 'pdi', actor: 'pdi', via: 'pdi_signature', summary: `pdi decision ${event.decision} on ${event.change}: ${event.gate} ${event.outcome} (nothing to approve here)` });
        return { recorded: true, approved: [], skipped: [] };
      }
      const approved: string[] = [];
      const skipped: { key: string; reason: string }[] = [];
      // The change's stories in every workspace (F5); each approval is recorded where the story is.
      for (const { w, result, changes } of await changeParts(orgId)) {
        const mine: string[] = [];
        for (const key of changes.find((c) => c.change === event.change)?.items ?? []) {
          const item = result.items.find((i) => i.key === key)!;
          // Same rule as POST /api/items/:key/approve without force: forcing stays a human decision here.
          if (item.readiness === 'not_ready' && item.findings.some((f) => f.blocks && f.origin !== 'drift')) {
            skipped.push({ key, reason: `blocking issues: ${item.blockingIssues.join('; ') || 'see the item'}` });
            continue;
          }
          await w.engine.approve(key, { actor: 'pdi', via: 'pdi_signature' }, undefined, event.decision);
          mine.push(key);
        }
        approved.push(...mine);
        if (w.store !== auditStore && mine.length) await w.store.audit({ at, kind: 'pdi', actor: 'pdi', via: 'pdi_signature', summary: `pdi decision ${event.decision}: ${event.change} approved for implementation — approved ${mine.join(', ')}` });
        if (mine.length) await w.engine.analyze(`approval of ${event.change} from pdi (${event.decision})`);
      }
      await auditStore.audit({ at, kind: 'pdi', actor: 'pdi', via: 'pdi_signature', summary: `pdi decision ${event.decision}: ${event.change} approved for implementation — approved ${approved.join(', ') || 'none'}${skipped.length ? `, skipped ${skipped.map((s) => s.key).join(', ')}` : ''}` });
      return { approved, skipped };
    });
  });

  /**
   * A question asked in a chat app (step 16: DI Channels, Slack first). Signed like the pdi webhook, with the secret
   * shared with di-channels: `X-DI-Signature: v1=<hex HMAC-SHA256(CI_CHANNELS_SIGNING_SECRET, "<X-DI-Timestamp>.<raw body>")>`.
   * The author is the suite person when di-channels matched the Slack user to one (`author.suite_id`, by e-mail through
   * di-identity): their suite name, with the id kept on the question. Otherwise the chat display name, marked with the
   * platform.
   * Without the secret the route does not exist (404).
   */
  const channelsSecret = (opts.channels?.secret ?? process.env.CI_CHANNELS_SIGNING_SECRET) || undefined;
  await app.register(async (scope) => {
    scope.addContentTypeParser('application/json', { parseAs: 'string', bodyLimit: 16 * 1024 }, (_req, body, done) => done(null, body));
    scope.post('/api/webhooks/channels', { schema: { hide: true } }, async (req, reply) => {
      if (!channelsSecret) return notFound(req, reply);
      const raw = typeof req.body === 'string' ? req.body : '';
      const header = (name: string) => (typeof req.headers[name] === 'string' ? (req.headers[name] as string) : undefined);
      const problem = pdiSignatureProblem(channelsSecret, header('x-di-timestamp'), raw, header('x-di-signature'), new Date());
      if (problem) throw httpError(401, problem.replace(/X-PDI-/g, 'X-DI-'));
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw httpError(400, 'The body is not valid JSON');
      }
      const q = parseChannelQuestion(parsed);
      if (typeof q === 'string') throw httpError(400, q);
      // Step 6: the question names its organization by suite alias; without one it is the first organization's, as before.
      // Without accounts there are no organizations to look the alias up in: a named one is not here, rather than the
      // question landing in this installation's own workspace (DI Channels: "not set up for your organization yet").
      if (!accounts.enabled && q.organization !== undefined) throw httpError(404, `No organization ${q.organization}`);
      const orgId = !accounts.enabled
        ? undefined
        : q.organization === undefined
          ? accounts.homeOrgId
          : accounts.allOrgs().find((o) => suiteAliasOf(o.id, suiteCfg?.organization) === q.organization)?.id;
      if (accounts.enabled && !orgId) throw httpError(404, `No organization ${q.organization}`);
      const inOrg = orgId ? access.workspacesOf(orgId) : undefined;
      const w = inOrg
        ? q.workspace === undefined
          ? (inOrg.find((x) => x.id === DEFAULT_WORKSPACE) ?? (orgId !== accounts.homeOrgId && inOrg.length === 1 ? inOrg[0] : undefined))
          : inOrg.find((x) => x.id === q.workspace)
        : workspaces.get(q.workspace ?? DEFAULT_WORKSPACE);
      if (!w) throw httpError(404, `No workspace ${q.workspace ?? DEFAULT_WORKSPACE}${q.organization ? ` in the organization ${q.organization}` : ''}`);
      const suiteId = q.author.suite_id;
      const author = suiteId ? q.author.name : `${q.author.name} (Slack)`;
      const { question, duplicate } = await addQuestion(
        w.store,
        w.engine,
        q.item,
        { text: q.text, link: q.link, author, ...(suiteId && { authorId: suiteId }), via: { platform: q.platform, user: q.author.user, event: q.id } },
        { actor: author, via: 'channels_signature' },
      );
      // R2: the suggested wording waits on the item page, where the link below leads.
      if (!duplicate) inBackground(suggestWording(w.store, w.engine, question.id));
      const base = connect.publicUrl?.replace(/\/+$/, '');
      return { question, duplicate, ...(base && { url: `${base}/#${workspacePath(w.id === DEFAULT_WORKSPACE ? undefined : w.id)}/item/${encodeURIComponent(q.item)}` }) };
    });
  });

  // The connections summary for the suite console (di-contract 0.29.0, README.md, Konfiguracja). A machine route: the
  // guard lets it through to its own signature check (http.ts, MACHINE_READS). DS2: DI Definition's connections are its
  // own; without the secret the route does not exist, and the answer is read from what is stored, never fetched.
  const suiteConnectionsAllowed = applicationLimiter(SUITE_CONNECTIONS_PER_MINUTE, 60_000);
  // No querystring schema: a bad organization is a 400 after the signature check, not a 422 before it.
  app.get<{ Querystring: { organization?: unknown } }>(
    SUITE_CONNECTIONS_PATH,
    { schema: { hide: true } },
    async (req, reply): Promise<ConnectionsSummary | void> => {
      if (!suiteConnectionsKey) return notFound(req, reply);
      if (!suiteConnectionsAllowed(req.ip, Date.now())) throw httpError(429, 'Too many requests from this client; try again in a minute.', { 'retry-after': '60' });
      const header = (name: string) => (typeof req.headers[name] === 'string' ? (req.headers[name] as string) : undefined);
      const problem = suiteSignatureProblem(suiteConnectionsKey, header('x-di-timestamp'), req.url, header('x-di-signature'), new Date());
      if (problem) throw httpError(401, problem);
      const organization = typeof req.query.organization === 'string' ? req.query.organization : '';
      if (!ORGANIZATION_PATTERN.test(organization)) throw httpError(400, 'organization must be a suite organization alias (a-z, 0-9 and -, at most 63 characters).');
      reply.header('cache-control', 'no-store');
      const summary: ConnectionsSummary = { app: suiteAppId(suiteCfg?.clientId), organization, generated_at: contractTime(new Date().toISOString())!, connections: [] };
      // The installation is linked to one suite organization (CI_SUITE_ORGANIZATION); it holds the first organization's
      // workspaces (all of them in token mode). Any other alias gets no connections, not an error.
      if (!suiteCfg || organization !== suiteCfg.organization) return summary;
      const serverFiles = authMode !== 'accounts';
      const sources = await Promise.all(access.firstWorkspaces().map((w) => readWorkspaceSources(w, connect.mode)));
      summary.connections = summarizeConnections(sources.map((s) => placesOf(s)), toolsUsed(serverFiles));
      return summary;
    },
  );

  // A story's acceptance criteria for another suite application (step Q4 of DI Quality, src/suite-criteria.ts). A machine
  // route like the one above: the guard lets it through (http.ts, MACHINE_READS) to its own check of a suite service
  // account's token. Only the installation's suite organization and its workspaces; anything else is a 404.
  const suiteCriteriaAllowed = applicationLimiter(SUITE_CRITERIA_PER_MINUTE, 60_000);
  app.get<{ Querystring: { organization?: unknown; workspace?: unknown; key?: unknown } }>(
    SUITE_CRITERIA_PATH,
    { schema: { hide: true } },
    async (req, reply): Promise<{ organization: string; workspace: string; key: string; type: string; title: string; url?: string; criteria: Criterion[] } | void> => {
      if (!suiteCfg) return notFound(req, reply);
      const authorization = typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined;
      const given = /^Bearer\s+(\S+)$/i.exec(authorization ?? '')?.[1];
      // Step 6: an organization's criteria token reads its own organization; the suite service account the first one.
      const orgToken = accounts.enabled && given && isOrgToken(given) ? given : undefined;
      if (!orgToken && !criteriaTokens) return notFound(req, reply);
      if (!suiteCriteriaAllowed(req.ip, Date.now())) throw httpError(429, 'Too many requests from this client; try again in a minute.', { 'retry-after': '60' });
      let tokenOrg: string | undefined;
      if (orgToken) {
        const t = apiTokens.find(orgToken);
        if (!t) throw httpError(401, 'The token is not valid or was revoked.', { 'www-authenticate': 'Bearer' });
        if (t.scope !== 'criteria') throw httpError(403, 'The token is not a criteria token.');
        tokenOrg = t.orgId;
      } else {
        try {
          await criteriaTokens!.check(authorization);
        } catch (e) {
          if (e instanceof TokenRefused) throw httpError(e.status, e.message, e.status === 401 ? { 'www-authenticate': 'Bearer' } : undefined);
          req.log.warn(`The suite's keys could not be read: ${e instanceof Error ? e.message : String(e)}`);
          throw httpError(503, 'The suite identity service cannot be reached; try again later.', { 'retry-after': '60' });
        }
      }
      const q = req.query;
      const organization = typeof q.organization === 'string' ? q.organization : '';
      const workspace = q.workspace === undefined ? DEFAULT_WORKSPACE : typeof q.workspace === 'string' ? q.workspace : '';
      const key = typeof q.key === 'string' ? q.key : '';
      if (!ORGANIZATION_PATTERN.test(organization)) throw httpError(400, 'organization must be a suite organization alias (a-z, 0-9 and -, at most 63 characters).');
      if (!new RegExp(WORKSPACE_ID_PATTERN).test(workspace)) throw httpError(400, 'workspace must be a workspace id such as mobile.');
      if (key.length > 64 || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(key)) throw httpError(400, 'key must be a work item key such as PAY-123.');
      reply.header('cache-control', 'no-store');
      if (tokenOrg && suiteAliasOf(tokenOrg, suiteCfg.organization) !== organization) throw httpError(403, `The token does not belong to the suite organization ${organization}.`);
      const w = tokenOrg
        ? access.workspacesOf(tokenOrg).find((x) => x.id === workspace)
        : organization === suiteCfg.organization
          ? access.firstWorkspaces().find((x) => x.id === workspace)
          : undefined;
      if (!w) throw httpError(404, `No workspace ${workspace} in the suite organization ${organization}.`);
      try {
        if (!w.engine.state.context) await ensure(w.engine);
      } catch (e) {
        req.log.warn(`Workspace ${w.id} could not be read for criteria: ${e instanceof Error ? e.message : String(e)}`);
        throw httpError(503, 'The workspace cannot be read now; try again later.', { 'retry-after': '60' });
      }
      const item = w.engine.state.context?.requirements.find((r) => r.key === key);
      if (!item) throw httpError(404, `No work item ${key} in workspace ${workspace}.`);
      const base = connect.publicUrl?.replace(/\/+$/, '');
      return {
        organization,
        workspace: w.id,
        key: item.key,
        type: item.type,
        title: item.title,
        ...(base && { url: `${base}/#${workspacePath(w.id === DEFAULT_WORKSPACE ? undefined : w.id)}/item/${encodeURIComponent(item.key)}` }),
        criteria: criteriaOf(item),
      };
    },
  );

  // A story for the agent factory (AN12 step 5, src/suite-stories.ts): tf's intake reads its criteria and the findings
  // people accepted from its comments with the person's `tf login` token, which carries this application's audience
  // without its roles. A machine route like the two above (http.ts, MACHINE_READ_PREFIXES); only an organization the
  // token names and this installation serves; anything else is a 403 or a 404.
  const suiteStoriesAllowed = applicationLimiter(SUITE_STORIES_PER_MINUTE, 60_000);
  app.get<{ Params: { key: string }; Querystring: { organization?: unknown; workspace?: unknown } }>(
    `${SUITE_STORIES_PREFIX}:key`,
    { schema: { hide: true } },
    async (req, reply): Promise<SuiteStory | void> => {
      if (!suiteCfg || !criteriaTokens) return notFound(req, reply);
      if (!suiteStoriesAllowed(req.ip, Date.now())) throw httpError(429, 'Too many requests from this client; try again in a minute.', { 'retry-after': '60' });
      const authorization = typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined;
      let organization: string;
      try {
        const reader = storyReader(await criteriaTokens.claims(authorization, 'Sign in with tf login and send its token: Authorization: Bearer <token>.'));
        organization = storyOrganization(reader, req.query.organization);
      } catch (e) {
        if (e instanceof TokenRefused) throw httpError(e.status, e.message, e.status === 401 ? { 'www-authenticate': 'Bearer' } : undefined);
        req.log.warn(`The suite's keys could not be read: ${e instanceof Error ? e.message : String(e)}`);
        throw httpError(503, 'The suite identity service cannot be reached; try again later.', { 'retry-after': '60' });
      }
      const workspace = req.query.workspace === undefined ? DEFAULT_WORKSPACE : typeof req.query.workspace === 'string' ? req.query.workspace : '';
      const key = req.params.key;
      if (!new RegExp(WORKSPACE_ID_PATTERN).test(workspace)) throw httpError(400, 'workspace must be a workspace id such as mobile.');
      if (key.length > 64 || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(key)) throw httpError(400, 'key must be a work item key such as PAY-123.');
      reply.header('cache-control', 'no-store');
      // The installation's own suite organization holds the first organization's workspaces (all of them in token mode);
      // another organization of the installation is found by its alias.
      const orgId = accounts.enabled ? accounts.allOrgs().find((o) => suiteAliasOf(o.id, suiteCfg.organization) === organization)?.id : undefined;
      const pool = organization === suiteCfg.organization ? access.firstWorkspaces() : orgId ? access.workspacesOf(orgId) : [];
      const w = pool.find((x) => x.id === workspace);
      if (!w) throw httpError(404, `No workspace ${workspace} in the suite organization ${organization}.`);
      try {
        if (!w.engine.state.context) await ensure(w.engine);
      } catch (e) {
        req.log.warn(`Workspace ${w.id} could not be read for a story: ${e instanceof Error ? e.message : String(e)}`);
        throw httpError(503, 'The workspace cannot be read now; try again later.', { 'retry-after': '60' });
      }
      const item = w.engine.state.context?.requirements.find((r) => r.key === key);
      if (!item) throw httpError(404, `No work item ${key} in workspace ${workspace}.`);
      const base = connect.publicUrl?.replace(/\/+$/, '');
      return suiteStory({
        organization,
        workspace: w.id,
        item,
        findings: (await w.store.commentFindings())[item.key],
        ...(base && { url: `${base}/#${workspacePath(w.id === DEFAULT_WORKSPACE ? undefined : w.id)}/item/${encodeURIComponent(item.key)}` }),
      });
    },
  );

  // The organization's model for the suite's Admin Console (AN14 step 3, di-contract 0.40.0, src/suite-model.ts): read the
  // gateway's model list, check a model, say whether DI Definition's AI is on. Machine routes like the two above (http.ts,
  // MACHINE_READS and MACHINE_POSTS), signed by the console with CI_SUITE_MODEL_SECRET over the method, the path with its query and the
  // raw body; without the secret they do not exist. Only the installation's suite organization; nothing is stored.
  const suiteModelAllowed = applicationLimiter(SUITE_MODEL_PER_MINUTE, 60_000);
  /**
   * The installation's own AI (the platform's model, or a provider key), for the status when the organization set none.
   * The provider keys serve the first organization only (decision 7), so another organization sees just the platform's.
   */
  const ownAi = (own: boolean): { model?: string } | undefined =>
    aiPlatform ? { model: aiPlatform.provider.model } : own && ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'AZURE_OPENAI_API_KEY', 'CUSTOM_AI_API_KEY'].some((k) => process.env[k]) ? {} : undefined;
  /** The suite organizations this installation serves: its own and those of its other organizations. */
  const servedAliases = (): Set<string> =>
    new Set([suiteModel?.organization, ...(accounts.enabled ? accounts.allOrgs().filter((o) => o.id !== accounts.homeOrgId).map((o) => o.suite) : [])].filter((a): a is string => !!a));
  await app.register(async (scope) => {
    scope.addContentTypeParser('application/json', { parseAs: 'string', bodyLimit: 4 * 1024 }, (_req, body, done) => done(null, body));
    /** The signature, the limit and the organization; the organization when all hold, else the route answers itself. */
    const admitted = async (req: FastifyRequest<{ Querystring: { organization?: unknown } }>, reply: FastifyReply): Promise<string | undefined> => {
      const secret = suiteModel?.settings.secret;
      if (!suiteModel || !secret) {
        await notFound(req, reply);
        return undefined;
      }
      if (!suiteModelAllowed(req.ip, Date.now())) throw httpError(429, 'Too many requests from this client; try again in a minute.', { 'retry-after': '60' });
      const header = (name: string) => (typeof req.headers[name] === 'string' ? (req.headers[name] as string) : undefined);
      const body = typeof req.body === 'string' ? req.body : '';
      const problem = modelSignatureProblem(secret, header('x-di-timestamp'), req.method, req.url, body, header('x-di-signature'), new Date());
      if (problem) throw httpError(401, problem);
      const organization = req.query.organization;
      if (!isOrganization(organization)) throw httpError(400, 'organization must be a suite organization alias (a-z, 0-9 and -, at most 63 characters).');
      if (!servedAliases().has(organization)) throw httpError(404, `This installation is not linked to the suite organization ${organization}.`);
      reply.header('cache-control', 'no-store');
      return organization;
    };
    const answer = <T extends object>(v: T | { unavailable: number; message: string }): T => {
      if ('unavailable' in v) throw httpError(v.unavailable, v.message, v.unavailable === 503 ? { 'retry-after': '60' } : undefined);
      return v;
    };
    scope.get<{ Querystring: { organization?: unknown } }>(`${MODEL_PATH}/models`, { schema: { hide: true } }, async (req, reply) => {
      const organization = await admitted(req, reply);
      if (!organization) return reply;
      return answer(await suiteModel!.forOrganization(organization).list());
    });
    scope.post<{ Querystring: { organization?: unknown } }>(`${MODEL_PATH}/check`, { schema: { hide: true } }, async (req, reply) => {
      const organization = await admitted(req, reply);
      if (!organization) return reply;
      let request: unknown;
      try {
        request = JSON.parse(typeof req.body === 'string' ? req.body : '');
      } catch {
        throw httpError(400, 'The body must be JSON: { "model": …, "by": { "name": …, "id": … } }.');
      }
      const r = request as { model?: unknown; by?: unknown } | null;
      if (!r || typeof r !== 'object' || Array.isArray(r) || Object.keys(r).sort().join() !== 'by,model' || typeof r.model !== 'string' || !isGatewayModel(r.model) || !isPerson(r.by))
        throw httpError(400, 'The body must be { "model": <a model id>, "by": { "name": …, "id": … } } and nothing else.');
      return answer(await suiteModel!.forOrganization(organization).check(r.model, r.by));
    });
    scope.get<{ Querystring: { organization?: unknown } }>(`${MODEL_PATH}/status`, { schema: { hide: true } }, async (req, reply) => {
      const organization = await admitted(req, reply);
      if (!organization) return reply;
      return answer(await suiteModel!.forOrganization(organization).status(ownAi(organization === suiteModel!.organization)));
    });
  });

  // ------------------------------------------------------------------ web UI
  if (opts.webDir && existsSync(opts.webDir)) {
    await app.register(fastifyStatic, { root: opts.webDir });
    app.setNotFoundHandler((req, reply) => (req.url.startsWith('/api/') ? notFound(req, reply) : reply.sendFile('index.html')));
  } else {
    app.setNotFoundHandler(notFound);
  }
  if (opts.webDir && !existsSync(opts.webDir)) {
    app.get('/', (_req, reply) =>
      reply
        .type('text/html')
        .send(
          '<!doctype html><meta charset="utf-8"><title>Continuous Intelligence</title><body style="font:15px system-ui;max-width:640px;margin:60px auto;line-height:1.5">' +
            '<h2>The web UI has not been built yet</h2><p>The API is running, but <code>packages/web/dist</code> is missing. Run:</p>' +
            '<pre style="background:#f1f3f6;padding:12px;border-radius:8px">npm run build\nnpm start</pre>' +
            '<p>or use <code>npm run dev</code> and open <a href="http://localhost:5173">http://localhost:5173</a>.</p></body>',
        ),
    );
  }

  app.addHook('onClose', async () => {
    for (const w of workspaces.all()) w.engine.stop();
  });
  // The pool closes last: whatever order the hooks run in, pdi's last delivery and the engines are done with it first.
  if (pool)
    app.addHook('onClose', async () => {
      for (const w of workspaces.all()) w.engine.stop();
      await deliverPdi().catch(() => undefined);
      await usage.idle().catch(() => undefined);
      await pool.end();
    });
  return { app, storage, engine: main.engine, store: main.store, pdi, deliverPdi, workspaces, accounts, betaJob, usage, alerts, settle: () => settle() };
}
