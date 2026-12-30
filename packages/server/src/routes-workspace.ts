import type { FastifyInstance, FastifyRequest } from 'fastify';
import { AUTO_CLOSE_DECISION_TYPE, acceptanceStats, parseAcceptanceCriteria, activeDecisions, checkTask, type CheckTaskOptions, type IssueType, autoCloseDecision, DEMO_SCENARIOS, DEFAULT_MODELS, clearFigmaCache, clearFigmaCacheOfToken, errorMessage, impactAnalysis, recordDecision, withdrawDecision, type ActiveDecision, type HumanQuestion, type AnalysisResult, type DecisionEffect, type NewDecision, type WithdrawnDecision } from '@ci/core';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Access } from './access.js';
import { ConnectError, figmaStatus, removeFigmaToken, saveFigmaToken, stateCookie, type ConnectConfig } from './connections.js';
import { proposalEvent, recordAutoClose } from './auto-close.js';
import { BUDGET_PREFIX, effectiveAi } from './ai-budget.js';
import { withRepoDecisions, type Engine } from './engine.js';
import { actorOf, httpError } from './http.js';
import { CommentFindingError, commentFindingsView, decideCommentFinding, type CommentFindingAction } from './comment-findings.js';
import { addQuestion, decideWording, mayDecideWording, suggestWording, type WordingAction } from './questions.js';
import { changeQuestionGroup, type GroupAction } from './question-groups.js';
import { setMeToo } from './me-too.js';
import { MUTATION, READ_POST, answerActionBody, checkBody, answerParams, approveBody, commentFindingBody, commentFindingParams, atlassianSiteBody, decisionBody, figmaTokenBody, errors, humanQuestionBody, humanQuestionParams, idParams, meTooBody, meTooParams, questionGroupBody, questionGroupParams, impactQuery, itemKeyParams, settingsBody, withdrawBody, wordingActionBody } from './schemas.js';
import { deepMerge, type AuditEntry, type Settings } from './store.js';
import type { Workspace } from './workspaces.js';

/** Weak validator for optimistic concurrency on settings (API-07). */
const etagOf = (s: Settings) => `"${createHash('sha256').update(JSON.stringify(s)).digest('hex').slice(0, 20)}"`;

/**
 * Whether the AWS SDK default credential chain has a source to use for Bedrock: access keys, a shared profile or SSO,
 * a Bedrock API key, or an IAM role (EKS web identity, ECS/Fargate/App Runner task role, EKS Pod Identity).
 * An EC2 instance profile is only reachable through IMDS and is not detected here.
 */
export const awsCredentialsConfigured = (env: Record<string, string | undefined> = process.env) =>
  [
    'AWS_ACCESS_KEY_ID',
    'AWS_PROFILE',
    'AWS_BEARER_TOKEN_BEDROCK',
    'AWS_WEB_IDENTITY_TOKEN_FILE',
    'AWS_CONTAINER_CREDENTIALS_RELATIVE_URI',
    'AWS_CONTAINER_CREDENTIALS_FULL_URI',
  ].some((name) => !!env[name]);

/** What `checkBody` accepts. */
interface CheckBody {
  title: string;
  description?: string;
  acceptanceCriteria?: string[] | string;
  type?: IssueType;
  relatedKeys?: string[];
  ai?: boolean;
}

/** Callers that are not a person: they never accept or strike a finding from comments (AN12, decision 3). */
const MACHINES = new Set(['read_token', 'org_token', 'pdi_signature', 'channels_signature']);

/** Only leaf work items are approved; feature and epic readiness is derived from their stories. */
const APPROVABLE = new Set(['story', 'bug']);

/** The analysis of a workspace, run once if there is none yet. */
export const ensure = async (engine: Engine): Promise<AnalysisResult> => engine.state.result ?? (await engine.analyze('initial'));

/**
 * The platform's AI as a workspace sees it (T4): who sets the provider and model, and this month's spend against the
 * limit. Absent when the workspace chooses its own AI.
 */
export function aiPlatformView(engine: Engine) {
  const p = engine.aiPlatform;
  if (!p?.config) return {};
  const { provider, model, effort } = p.config.provider;
  const b = p.budget?.status(p.workspace);
  return {
    aiPlatform: {
      provider,
      model,
      ...(effort && { effort }),
      ...(b && { budget: { month: b.month, ...(b.limitUsd !== undefined && { limitUsd: b.limitUsd }), spentUsd: b.spentUsd, exhausted: b.exhausted, unpricedCalls: b.unpricedCalls } }),
    },
  };
}

/**
 * A workspace's own webhook secret (T9): derived from CI_WEBHOOK_SECRET, so a team that configures its Jira webhook
 * learns only its own and cannot trigger another workspace's analyses. The global secret stays the operator's.
 */
export const workspaceWebhookSecret = (secret: string, workspace: string) => createHmac('sha256', secret).update(`webhook:${workspace}`).digest('base64url').slice(0, 32);

const sameText = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Hides a `secret` query parameter (webhook URLs carry one), for logs. */
export const withoutSecret = (url: string) => url.replace(/([?&]secret=)[^&]*/gi, '$1[hidden]');

/** Who acted and how they were authorized, for audit entries. */
export const who = (req: FastifyRequest, body?: { by?: string; decidedBy?: string } | null) => ({ actor: actorOf(req, body), via: req.principal ?? undefined });

/**
 * An entry about the operator's work for the installation, which names other organizations. Those from before the mark
 * are known by their wording.
 */
const ofInstallation = (e: AuditEntry) => !!e.installation || (e.kind === 'member' && /^(Organization .* opened with workspace .*; Owner invited$|Beta (application from|invitation for|of) )/.test(e.summary));

export interface WorkspaceRouteDeps {
  /** The workspace a request addresses (`default` under /api, `:ws` under /api/w/:ws). */
  of: (req: FastifyRequest) => Workspace;
  access: Access;
  connect: ConnectConfig;
  /** Whether a client may run one more task pre-check now (POST /check); shared by every workspace. */
  checkAllowed: (client: string, now: number) => boolean;
  /** Work that must not hold the response but must finish before the server closes (R2: the wording suggestion). */
  background: (work: Promise<unknown>) => void;
}

/**
 * The routes of one workspace (F5, docs/WORKSPACES-F5-PLAN.md): analysis, items, decisions, approvals, settings,
 * connections, drift, audit, demo, source webhooks and live updates. Registered under `/api` for `default` and under
 * `/api/w/:ws` for every workspace.
 */
export async function workspaceRoutes(app: FastifyInstance, { of, access, connect, checkAllowed, background }: WorkspaceRouteDeps) {
  // ------------------------------------------------------------------ analysis
  app.get('/analysis', async (req) => {
    const { engine } = of(req);
    const result = await ensure(engine);
    return { ...result, running: engine.state.running, lastReason: engine.state.lastReason };
  });

  app.post('/analyze', { schema: { summary: 'Run an analysis now', ...MUTATION } }, async (req) => {
    const { engine } = of(req);
    return engine.analyze('manual');
  });

  app.get<{ Params: { key: string } }>('/items/:key', { schema: { params: itemKeyParams, response: errors(404, 422) } }, async (req) => {
    const { store, engine } = of(req);
    const result = await ensure(engine);
    const item = result.items.find((i) => i.key === req.params.key);
    if (!item) throw httpError(404, `No work item ${req.params.key}`);
    const [decisions, approvals] = await Promise.all([store.decisions(), store.approvals()]);
    const req0 = engine.state.context?.requirements.find((r) => r.key === item.key);
    const children = result.items.filter((i) => i.epicKey === item.key || engine.state.context?.requirements.find((r) => r.key === i.key)?.parentKey === item.key);
    return {
      item,
      // Criteria numbered AC-1…AC-n as tests name them (G4), also when the connector did not group them.
      source: req0 && (req0.acScenarios ? req0 : { ...req0, acScenarios: parseAcceptanceCriteria(req0.acceptanceCriteria) }),
      children: children.map((c) => ({ key: c.key, type: c.type, title: c.title, health: c.health, healthStatus: c.healthStatus, readiness: c.readiness })),
      decisions: decisions.filter((d) => d.itemKey === item.key && d.status === 'active'),
      decisionHistory: decisions.filter((d) => d.itemKey === item.key && d.status !== 'active'),
      approval: approvals.find((a) => a.itemKey === item.key),
      drift: (await store.driftLog()).filter((d) => d.impactedItems.includes(item.key)).slice(-30).reverse(),
      commentFindings: commentFindingsView((await store.commentFindings())[item.key]),
    };
  });

  // ------------------------------------------------------------------ findings from comments (AN12)
  /**
   * A person accepts or strikes a finding the model proposed from the story's comments, or takes that back. Only a
   * person decides (decision 3, DI4): a machine token or another service's signature is refused.
   */
  app.post<{ Params: { key: string; id: string }; Body: { action: CommentFindingAction; by?: string } }>(
    '/items/:key/comment-findings/:id',
    { schema: { summary: 'Accept or strike a finding proposed from the comments of a story', params: commentFindingParams, body: commentFindingBody, response: errors(403, 404, 409, 422), ...MUTATION } },
    async (req) => {
      const { store } = of(req);
      if (req.principal && MACHINES.has(req.principal)) throw httpError(403, 'Only a person accepts or strikes a finding from comments');
      const by = who(req, req.body);
      const person = { name: by.actor, ...(req.account?.suiteSub && { id: req.account.suiteSub }) };
      let finding;
      try {
        finding = await decideCommentFinding(store, req.params.key, req.params.id, req.body.action, person);
      } catch (e) {
        if (e instanceof CommentFindingError) throw httpError(e.statusCode, e.message);
        throw e;
      }
      const verb = req.body.action === 'accept' ? 'accepted' : req.body.action === 'strike' ? 'struck' : 'reopened';
      await store.audit({ at: new Date().toISOString(), kind: 'comment_finding', ...by, summary: `${req.params.key}: finding from comment ${finding.source.ref} ${verb} (${finding.kind})` });
      return { finding, commentFindings: commentFindingsView((await store.commentFindings())[req.params.key]) };
    },
  );

  app.get<{ Params: { key: string } }>('/items/:key/graph', { schema: { params: itemKeyParams, response: errors(404, 422) } }, async (req) => {
    const { engine } = of(req);
    await ensure(engine);
    const g = engine.state.graph!;
    const center = `jira:${req.params.key}`;
    if (!g.entities.has(center)) throw httpError(404, `No work item ${req.params.key}`);
    const hood = g.neighbourhood(center, 1);
    const ids = new Set(hood.keys());
    return {
      center,
      nodes: [...ids].map((id) => {
        const e = g.entities.get(id)!;
        return { id, kind: e.kind, source: e.source, title: e.title, url: e.url };
      }),
      edges: g.relations.filter((r) => ids.has(r.from) && ids.has(r.to)),
    };
  });

  // ------------------------------------------------------------------ pre-check of a task (TODO: prekontrola zlecenia)
  /**
   * A task given as text, checked before work: the workspace's rules on a draft in its context, and what it states
   * against the active decisions. A read sent as POST: nothing is stored (no decision, snapshot, drift or history);
   * only an AI call is recorded, as every AI call is, and counted against the workspace's AI limit.
   */
  app.post<{ Body: CheckBody }>(
    '/check',
    {
      schema: {
        summary: 'Check a task given as text before work (stateless; nothing is stored)',
        description:
          'Runs the rules on a draft work item built from the text and the workspace context, and compares what it states with the active decisions. ' +
          'Answers readiness, blocking findings with evidence, questions with options, conflicts with decisions and notes. A read: the read token suffices.',
        body: checkBody,
        response: errors(422, 429),
        ...READ_POST,
      },
    },
    async (req) => {
      const { store, engine } = of(req);
      if (!checkAllowed(req.account?.userId ?? req.ip, Date.now())) throw httpError(429, 'Too many task checks from this client; try again in a minute.', { 'retry-after': '60' });
      const b = req.body;
      // The workspace's context as the read routes see it: analysed once if there is no analysis yet.
      if (!engine.state.context) await ensure(engine);
      const context = engine.state.context!;
      const settings = await store.settings();
      const decisions = withRepoDecisions(activeDecisions(await store.decisions()), context).filter((d) => d.status === 'active');
      const criteria = typeof b.acceptanceCriteria === 'string' ? b.acceptanceCriteria.split(/\r?\n/).map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '')) : b.acceptanceCriteria;
      const notes: string[] = [];
      const audits: Promise<void>[] = [];
      let ai: CheckTaskOptions['ai'];
      if (b.ai) {
        const { analyzer, prices, source, note } = await engine.aiAnalyzer(settings);
        const budget = source === 'own' ? engine.aiPlatform?.budget?.status(engine.aiPlatform.workspace) : undefined;
        if (settings.ai.runOn === 'never') notes.push('AI review skipped: this workspace sends nothing to a model (Settings → AI provider → Run semantic review: never).');
        else if (note) notes.push(note);
        else if (!analyzer) notes.push('AI review skipped: no AI provider is configured for this workspace.');
        else if (budget?.exhausted) notes.push(`AI review skipped: ${BUDGET_PREFIX}.`);
        else
          ai = {
            analyzer,
            maxCharsPerSource: settings.security.maxCharsPerSource,
            redactPersonalData: settings.security.redactPersonalData,
            prices,
            onAudit: (rec) => {
              // Every call that reached a model is recorded when the workspace asks for it; nothing else of the check is.
              if (!settings.security.auditAiDecisions || rec.cached || rec.error?.startsWith(BUDGET_PREFIX)) return;
              audits.push(
                store.audit({
                  at: rec.at,
                  kind: 'ai_call',
                  actor: `${rec.provider}/${rec.model}`,
                  via: req.principal ?? undefined,
                  summary: rec.error ? `AI pre-check of a task failed: ${rec.error}` : `AI pre-check of a task (not stored): ${rec.findings} findings, ${rec.challenges} questions`,
                  details: { inputHash: rec.inputHash, latencyMs: rec.latencyMs, usage: rec.usage, costUsd: rec.costUsd },
                }),
              );
            },
          };
      }
      const { check, aiErrors, aiReviewed } = await checkTask(context, { ...b, acceptanceCriteria: criteria }, { decisions, policy: settings.policy, ai });
      await Promise.all(audits);
      const aiNotes = aiErrors.map((e) => (e.includes(BUDGET_PREFIX) ? e.slice(e.indexOf(BUDGET_PREFIX)) : `AI review failed: ${e}`));
      return { ...check, notes: [...check.notes, ...notes, ...aiNotes], ai: ai && aiReviewed && !aiNotes.length ? { used: true, provider: ai.analyzer.provider, model: ai.analyzer.model } : { used: false } };
    },
  );

  app.post<{ Params: { key: string } }>('/items/:key/ai-review', { schema: { params: itemKeyParams, response: errors(400, 422), ...MUTATION } }, async (req) => {
    const { store, engine } = of(req);
    const s = await store.settings();
    if (s.ai.runOn === 'never') throw httpError(400, 'AI review is switched off for this workspace (Settings → AI provider → Run semantic review: never).');
    if (effectiveAi(s.ai, engine.aiPlatform?.config).provider === 'none') throw httpError(400, 'No AI provider configured. Choose one in Settings → AI Provider.');
    const result = await engine.analyze(`AI review of ${req.params.key}`, { aiKeys: [req.params.key] });
    return { item: result.items.find((i) => i.key === req.params.key), errors: result.ai.errors };
  });

  app.post<{ Params: { key: string }; Body: { by?: string; force?: boolean; reason?: string } }>(
    '/items/:key/approve',
    { schema: { summary: 'Approve a story as ready for implementation', params: itemKeyParams, body: approveBody, response: errors(400, 404, 409, 422), ...MUTATION } },
    async (req) => {
    const { engine } = of(req);
    const result = await ensure(engine);
    const item = result.items.find((i) => i.key === req.params.key);
    if (!item) throw httpError(404, `No work item ${req.params.key}`);
    if (!APPROVABLE.has(item.type)) throw httpError(409, `${item.key} is a ${item.type}; its readiness is derived from its stories and cannot be approved directly.`);
    let forced: { reason: string } | undefined;
    // Drift alone (P4 review_required) is cleared by re-approving; anything else blocking needs a forced approval.
    if (item.readiness === 'not_ready' && item.findings.some((f) => f.blocks && f.origin !== 'drift')) {
      if (!req.body?.force) throw httpError(409, `${item.key} has blocking issues and cannot be approved.`);
      const reason = req.body.reason?.trim();
      if (!reason) throw httpError(400, 'A forced approval requires a reason.');
      forced = { reason: reason.slice(0, 2000) };
    }
    await engine.approve(item.key, who(req, req.body), forced);
    return engine.analyze(`approval of ${item.key}`);
    },
  );

  app.delete<{ Params: { key: string }; Body: { by?: string; reason?: string } | null }>('/items/:key/approve', { schema: { params: itemKeyParams, body: withdrawBody, response: errors(422), ...MUTATION } }, async (req) => {
    const { store, engine } = of(req);
    const reason = req.body?.reason?.trim().slice(0, 2000);
    await store.updateApprovals((all) => all.filter((a) => a.itemKey !== req.params.key));
    await store.audit({ at: new Date().toISOString(), kind: 'approval_removed', ...who(req, req.body), summary: `Approval of ${req.params.key} withdrawn${reason ? ` — ${reason}` : ''}` });
    return engine.analyze(`approval withdrawn for ${req.params.key}`);
  });

  // ------------------------------------------------------------------ decisions
  /** What `decisionBody` accepts; the server sets the rest. */
  interface DecisionBody {
    questionId: string;
    itemKey: string;
    answer: string;
    findingId?: string;
    topic?: string;
    question?: string;
    note?: string;
    decidedBy?: string;
    by?: string;
    effect?: DecisionEffect;
    reason?: string;
    changeReason?: string;
    revisitOn?: string;
  }
  app.get('/decisions', async (req) => {
    const { store } = of(req);
    return store.decisions();
  });

  app.post<{ Body: DecisionBody }>('/decisions', { schema: { summary: 'Answer a question or confirm a finding', body: decisionBody, response: errors(400, 422), ...MUTATION } }, async (req) => {
    const { store, engine, decisionSink } = of(req);
    const b = req.body;
    const by = who(req, b);
    if (!b?.questionId || !b.itemKey || !b.answer?.trim()) throw httpError(400, 'questionId, itemKey and answer are required');
    const input: NewDecision = {
      questionId: b.questionId,
      findingId: b.findingId ?? b.questionId,
      itemKey: b.itemKey,
      topic: (b.topic ?? 'general').slice(0, 80),
      question: (b.question ?? '').slice(0, 500),
      answer: b.answer.trim(),
      note: b.note?.trim() || undefined,
      decidedBy: by.actor,
      decidedAt: new Date().toISOString(),
      effect: b.effect ?? 'resolve',
      changeReason: (b.reason ?? b.changeReason)?.trim(),
      ...(b.revisitOn && { revisitOn: b.revisitOn }),
    };
    let decision!: ActiveDecision;
    await store.updateDecisions((all) => {
      const r = recordDecision(all, input);
      decision = r.decision;
      return r.all;
    });
    const change = decision.supersedes && decision.changeReason ? ` [v${decision.version}, replaces previous answer: ${decision.changeReason}]` : decision.version > 1 ? ` [v${decision.version}]` : '';
    await store.audit({ at: decision.decidedAt, kind: 'decision', ...by, summary: `${decision.itemKey}: "${decision.question}" → ${decision.answer} (${decision.effect}${decision.revisitOn ? ` until ${decision.revisitOn}` : ''})${change}` });
    await decisionSink?.(decision);
    const result = await engine.analyze(`decision on ${decision.itemKey}`);
    return { decision, item: result.items.find((i) => i.key === decision.itemKey) };
  });

  // ------------------------------------------------------------------ questions people ask (R1, docs/REFINEMENT-PLAN.md)
  /** Add a question or thought to a work item; the author is the signed-in person (shown to the whole team). */
  app.post<{ Params: { key: string }; Body: { text: string; link?: string; by?: string } }>(
    '/items/:key/questions',
    { schema: { summary: 'Ask a question on a work item', params: itemKeyParams, body: humanQuestionBody, response: errors(400, 404, 422), ...MUTATION } },
    async (req) => {
      const { store, engine } = of(req);
      const by = who(req, req.body);
      const { question, item } = await addQuestion(store, engine, req.params.key, { text: req.body.text, link: req.body.link, author: by.actor }, by);
      // R2: the AI's suggested wording arrives with the next analysis, never holding this answer.
      background(suggestWording(store, engine, question.id));
      return { question, item };
    },
  );

  /** R2: the author takes, edits or rejects the AI's suggested wording; their own text is kept as written. */
  app.post<{ Params: { key: string; id: string }; Body: { action: WordingAction; text?: string; by?: string } }>(
    '/items/:key/questions/:id/wording',
    { schema: { summary: 'Accept, edit or reject the suggested wording of a question', params: humanQuestionParams, body: wordingActionBody, response: errors(400, 403, 404, 409, 422), ...MUTATION } },
    async (req) => {
      const { store, engine } = of(req);
      const by = who(req, req.body);
      const mayDecide = (q: { author: string }) => mayDecideWording(req.account, q.author);
      return decideWording(store, engine, req.params.key, req.params.id, { action: req.body.action, text: req.body.text, mayDecide }, by);
    },
  );

  /** The Product Owner accepts a question for refinement: from now on it counts for readiness (owner's decision). */
  app.post<{ Params: { key: string; id: string }; Body: { by?: string } | null }>(
    '/items/:key/questions/:id/accept',
    { schema: { summary: 'Accept a question so it counts for readiness', params: humanQuestionParams, body: withdrawBody, response: errors(404, 409, 422), ...MUTATION } },
    async (req) => {
      const { store, engine } = of(req);
      const by = who(req, req.body);
      const at = new Date().toISOString();
      let found: HumanQuestion | undefined;
      await store.updateHumanQuestions((all) =>
        all.map((q) => {
          if (q.id !== req.params.id || q.itemKey !== req.params.key) return q;
          found = q.accepted ? q : { ...q, accepted: true, acceptedBy: by.actor, acceptedAt: at };
          return found;
        }),
      );
      if (!found) throw httpError(404, `No question ${req.params.id} on ${req.params.key}`);
      if (found.acceptedAt !== at) throw httpError(409, `Question ${req.params.id} was already accepted by ${found.acceptedBy ?? 'someone'}`);
      await store.audit({ at, kind: 'question_accepted', ...by, summary: `${found.itemKey}: question ${found.id} accepted for refinement` });
      const next = await engine.analyze(`question accepted on ${found.itemKey}`);
      return { question: found, item: next.items.find((i) => i.key === found!.itemKey) };
    },
  );

  /** R3: merge or decline a proposed group of questions that ask the same thing, split one off, or undo the merge. */
  app.post<{ Params: { key: string; groupId: string }; Body: { action: GroupAction; findingId?: string; by?: string } }>(
    '/items/:key/question-groups/:groupId',
    { schema: { summary: 'Merge, decline, split or undo a group of questions that ask the same thing', params: questionGroupParams, body: questionGroupBody, response: errors(400, 404, 409, 422), ...MUTATION } },
    async (req) => {
      const { store, engine } = of(req);
      return changeQuestionGroup(store, engine, req.params.key, req.params.groupId, { action: req.body.action, findingId: req.body.findingId }, who(req, req.body));
    },
  );

  /** R4: "this is my question too" on an open question (`mine: true`), or taking it back (`mine: false`). */
  app.post<{ Params: { key: string; findingId: string }; Body: { mine: boolean; by?: string } }>(
    '/items/:key/findings/:findingId/me-too',
    { schema: { summary: 'Say an open question is yours too, or take it back', params: meTooParams, body: meTooBody, response: errors(404, 409, 422), ...MUTATION } },
    async (req) => {
      const { store, engine } = of(req);
      return setMeToo(store, engine, req.params.key, req.params.findingId, req.body.mine, who(req, req.body));
    },
  );

  // ------------------------------------------------------------------ answers found in sources (A2a, docs/AUTO-CLOSE-A2A-PLAN.md)
  /** Accept, edit or reject an answer proposal; accept and edit record the decision (`finding.auto_close`). */
  app.post<{ Params: { key: string; proposalId: string }; Body: { action: 'accept' | 'edit' | 'reject'; answer?: string; by?: string } }>(
    '/items/:key/answers/:proposalId',
    { schema: { summary: 'Accept, edit or reject an answer found in a source', params: answerParams, body: answerActionBody, response: errors(400, 404, 422), ...MUTATION } },
    async (req) => {
    const { store, engine, sink } = of(req);
      const result = await ensure(engine);
      const f = result.items.find((i) => i.key === req.params.key)?.findings.find((x) => x.answer?.id === req.params.proposalId);
      if (!f?.answer || !f.question) throw httpError(404, `No answer proposal ${req.params.proposalId} on ${req.params.key}`);
      const { action } = req.body;
      if (action === 'edit' && !req.body.answer?.trim()) throw httpError(400, 'An edited answer needs its text');
      const by = who(req, req.body);
      const at = new Date().toISOString();
      if (action === 'reject') {
        await recordAutoClose(store, [{ event: proposalEvent(f, 'rejected', at, { by: by.actor }), question: f.question.text, ...by }], sink);
        return { item: (await engine.analyze(`answer rejected on ${f.itemKey}`)).items.find((i) => i.key === f.itemKey) };
      }
      const input = autoCloseDecision(f, { by: by.actor, at, answer: action === 'edit' ? req.body.answer : undefined });
      let decision!: ActiveDecision;
      await store.updateDecisions((all) => {
        const r = recordDecision(all, input);
        decision = r.decision;
        return r.all;
      });
      await recordAutoClose(store, [{ event: proposalEvent(f, decision.draftEdited ? 'edited' : 'accepted', at, { by: by.actor, decisionId: decision.id }), question: f.question.text, answer: decision.answer, ...by }], sink);
      const next = await engine.analyze(`answer accepted on ${f.itemKey}`);
      return { decision, item: next.items.find((i) => i.key === f.itemKey) };
    },
  );

  /** Reopen an auto-closed finding: withdraws its decision; the proposal counts as rejected and is not made again. */
  app.post<{ Params: { id: string }; Body: { by?: string; reason?: string } | null }>(
    '/decisions/:id/reopen',
    { schema: { summary: 'Reopen a finding closed with an answer found in a source', params: idParams, body: withdrawBody, response: errors(404, 409, 422), ...MUTATION } },
    async (req) => {
    const { store, engine, sink } = of(req);
      const d = (await store.decisions()).find((x) => x.id === req.params.id && x.status === 'active');
      if (!d) throw httpError(404, 'No active decision with this id');
      if (d.decisionType !== AUTO_CLOSE_DECISION_TYPE) throw httpError(409, 'Only auto-closed decisions can be reopened; withdraw this decision instead.');
      const at = new Date().toISOString();
      const by = who(req, req.body);
      await store.updateDecisions((all) => withdrawDecision(all, d.id, by.actor, at, req.body?.reason?.slice(0, 2000)).all);
      const source = d.evidence?.[0];
      await recordAutoClose(store, [
        {
          event: { at, proposalId: d.proposalId ?? d.id, outcome: 'reopened', decisionType: AUTO_CLOSE_DECISION_TYPE, itemKey: d.itemKey, findingId: d.findingId, questionId: d.questionId, ...(source && { source: { source: source.source, entityId: source.entityId, title: source.title, ...(source.url && { url: source.url }) }, quote: source.excerpt }), decisionId: d.id, by: by.actor },
          question: d.question,
          ...by,
          ...(req.body?.reason?.trim() && { why: req.body.reason.trim().slice(0, 2000) }),
        },
      ], sink);
      return engine.analyze(`auto-closed answer reopened on ${d.itemKey}`);
    },
  );

  /** A2a: acceptance of the AI's drafts per decision type, against pdi's thresholds; it never changes the policy. */
  app.get('/decisions/acceptance', async (req) => {
    const { store } = of(req);
    return [acceptanceStats(await store.autoCloseLog())];
  });

  /** Decisions are never deleted: DELETE withdraws the active version and re-opens its finding. */
  app.delete<{ Params: { id: string }; Body: { by?: string; reason?: string } | null }>('/decisions/:id', { schema: { params: idParams, body: withdrawBody, response: errors(404, 422), ...MUTATION } }, async (req) => {
    const { store, engine, decisionSink } = of(req);
    const at = new Date().toISOString();
    const { actor: by, via } = who(req, req.body);
    let d: WithdrawnDecision | undefined;
    await store.updateDecisions((all) => {
      const r = withdrawDecision(all, req.params.id, by, at, req.body?.reason?.slice(0, 2000));
      d = r.decision;
      return r.all;
    });
    if (!d) throw httpError(404, 'No active decision with this id');
    await store.audit({ at, kind: 'decision_withdrawn', actor: by, via, summary: `Decision withdrawn: ${d.itemKey} "${d.question}" (was: ${d.answer})${d.withdrawReason ? ` — ${d.withdrawReason}` : ''}` });
    await decisionSink?.(d);
    return engine.analyze('decision withdrawn');
  });

  // ------------------------------------------------------------------ impact, drift, audit, rules
  app.get<{ Querystring: { q?: string } }>('/impact', { schema: { querystring: impactQuery, response: errors(400, 422) } }, async (req) => {
    const { engine } = of(req);
    const result = await ensure(engine);
    const q = (req.query.q ?? '').trim();
    if (!q) throw httpError(400, 'q is required');
    return impactAnalysis(engine.state.graph!, result, q);
  });

  app.get('/drift', async (req) => {
    const { store } = of(req);
    return (await store.driftLog()).slice(-300).reverse();
  });
  app.get('/history', async (req) => {
    const { store } = of(req);
    return store.history();
  });
  app.get('/audit', async (req) => {
    const { store } = of(req);
    const entries = await store.auditLog();
    return access.seesInstallation(req) ? entries : entries.filter((e) => !ofInstallation(e));
  });
  app.get('/ai/usage', async (req) => {
    const { store } = of(req);
    return store.aiUsage();
  });

  // ------------------------------------------------------------------ settings
  /** The workspace's webhook URLs with its own secret, for those who may change settings (Admin, admin token). */
  const webhookUrls = (req: FastifyRequest, ws: string) => {
    const secret = process.env.CI_WEBHOOK_SECRET;
    const admin = req.principal === 'admin_token' || req.principal === 'loopback' || (req.account && ['owner', 'admin'].includes(req.account.role));
    if (!secret || !admin) return {};
    const base = `${connect.publicUrl}/api${ws === 'default' ? '' : `/w/${encodeURIComponent(ws)}`}/webhooks`;
    const q = `?secret=${workspaceWebhookSecret(secret, ws)}`;
    return { webhooks: { jira: `${base}/jira${q}`, confluence: `${base}/confluence${q}`, figma: `${base}/figma${q}` } };
  };

  app.get('/settings', async (req, reply) => {
    const { store, atlassian, engine, id } = of(req);
    const s = await store.settings();
    const shared = engine.sharedSecrets();
    reply.header('etag', etagOf(s));
    return {
      settings: s,
      secrets: {
        // The server's shared tokens and keys serve only the default organization (decision 7): another one is not
        // told whether they are set.
        ...(shared && {
          JIRA_API_TOKEN: !!process.env.JIRA_API_TOKEN,
          CONFLUENCE_API_TOKEN: !!(process.env.CONFLUENCE_API_TOKEN ?? process.env.JIRA_API_TOKEN),
          FIGMA_TOKEN: !!process.env.FIGMA_TOKEN,
          ANTHROPIC_API_KEY: !!process.env.ANTHROPIC_API_KEY,
          OPENAI_API_KEY: !!process.env.OPENAI_API_KEY,
          AZURE_OPENAI_API_KEY: !!process.env.AZURE_OPENAI_API_KEY,
          CUSTOM_AI_API_KEY: !!process.env.CUSTOM_AI_API_KEY,
          AWS_CREDENTIALS: awsCredentialsConfigured(),
        }),
        CI_ENCRYPTION_KEY: !!process.env.CI_ENCRYPTION_KEY,
        ATLASSIAN_CLIENT_ID: !!connect.atlassian.clientId,
        ATLASSIAN_CLIENT_SECRET: !!connect.atlassian.clientSecret,
      },
      connectMode: connect.mode,
      sharedSecrets: shared,
      defaultModels: DEFAULT_MODELS,
      ...aiPlatformView(engine),
      ...webhookUrls(req, id),
      // The hosted service reads no files on the server: the web app hides those integrations (T9).
      serverFiles: engine.allowServerFiles,
      // Encryption at rest set by the service, not by the workspace (docs/TRUST.md).
      encryptionForced: store.alwaysEncrypt,
    };
  });

  app.put<{ Body: Partial<Settings> }>(
    '/settings',
    {
      schema: {
        summary: 'Update settings (partial). Requires If-Match with the ETag from GET /api/settings.',
        headers: { type: 'object', properties: { 'if-match': { type: 'string' } } },
        body: settingsBody,
        response: errors(400, 412, 422, 428),
        ...MUTATION,
      },
    },
    async (req, reply) => {
    const { store, engine } = of(req);
    const current = await store.settings();
    const ifMatch = req.headers['if-match'];
    if (!ifMatch) throw httpError(428, 'Send If-Match with the ETag from GET /api/settings, so concurrent edits are not lost.');
    if (ifMatch !== '*' && ifMatch !== etagOf(current)) throw httpError(412, 'Settings were changed by someone else. Reload them and apply your change again.');
    const i = req.body?.integrations as Record<string, { enabled?: boolean; reconstructionPath?: string; reportsPath?: string; specPath?: string } | undefined> | undefined;
    const filePaths = ['code', 'tests', 'openapi'].filter((k) => i?.[k] && (i[k]!.enabled || i[k]!.reconstructionPath || i[k]!.reportsPath || i[k]!.specPath));
    if (!engine.allowServerFiles && filePaths.length) throw httpError(422, `Reading files on the server (${filePaths.join(', ')}) is not available in the hosted service.`);
    const typeMap = req.body?.integrations?.jira?.issueTypeMap;
    const next = deepMerge(current, req.body ?? {});
    // A mapping is replaced as a whole, so removing a Jira type from it works.
    if (typeMap) next.integrations.jira.issueTypeMap = Object.fromEntries(Object.entries(typeMap).map(([k, v]) => [k.trim(), v]));
    if (next.ai.provider !== 'none' && !next.ai.model) next.ai.model = DEFAULT_MODELS[next.ai.provider];
    if (next.security.encryptStoredContext && !process.env.CI_ENCRYPTION_KEY) throw httpError(400, 'Set CI_ENCRYPTION_KEY on the server before enabling encryption at rest.');
    await store.saveSettings(next);
    await store.audit({ at: new Date().toISOString(), kind: 'settings', ...who(req), summary: 'Settings updated', details: req.body });
    await engine.reschedule();
    reply.header('etag', etagOf(await store.settings()));
    return { settings: next };
    },
  );

  app.post('/settings/test-connections', { schema: MUTATION }, async (req) => {
    const { store, engine } = of(req);
    const s = await store.settings();
    const out: Record<string, string> = {};
    try {
      const ctx = await engine.loadContext({ ...s, mode: 'live' });
      if (s.integrations.jira.enabled) out.jira = `OK — ${ctx.requirements.length} issues`;
      const code = ctx.documents.filter((d) => d.source === 'code').length;
      const api = ctx.documents.filter((d) => d.source === 'api').length;
      if (s.integrations.confluence.enabled) out.confluence = `OK — ${ctx.documents.length - code - api} pages`;
      if (s.integrations.openapi?.enabled) out.openapi = `OK — ${api} API operation${api === 1 ? '' : 's'}`;
      if (s.integrations.code.enabled) out.code = `OK — ${code} items reconstructed from code`;
      if (s.integrations.tests?.enabled && ctx.tests) {
        const t = ctx.tests;
        out.tests = `OK — ${t.length} test cases, ${t.filter((x) => x.status === 'failed').length} failed, ${t.filter((x) => x.refs.length).length} naming a criterion`;
      }
      if (s.integrations.figma.enabled) out.figma = `OK — ${ctx.frames.length} frames`;
    } catch (e) {
      out.error = errorMessage(e);
    }
    return out;
  });

  // ------------------------------------------------------------------ connections (CI_CONNECT_MODE=oauth)
  const connectFailed = (e: unknown) => {
    if (e instanceof ConnectError) throw httpError(e.code === 'mode' || e.code === 'config' ? 409 : 400, e.message);
    throw e;
  };
  app.get('/connections', async (req) => {
    const { store, atlassian } = of(req);
    return { mode: connect.mode, atlassian: await atlassian.status(), figma: await figmaStatus(store) };
  });

  // The workspace's own Figma token: an Admin enters it; the API only ever says whether there is one.
  app.put<{ Body: { token: string } }>('/connections/figma', { schema: { summary: "Set this workspace's own Figma token (stored encrypted, never returned)", body: figmaTokenBody, response: errors(400, 409, 422), ...MUTATION } }, async (req) => {
    const { store } = of(req);
    try {
      const previous = await saveFigmaToken(store, req.body.token.trim(), who(req).actor);
      if (previous) clearFigmaCacheOfToken(previous);
      await store.audit({ at: new Date().toISOString(), kind: 'connection', ...who(req), summary: previous ? 'Figma token replaced' : 'Figma token set' });
      return figmaStatus(store);
    } catch (e) {
      return connectFailed(e);
    }
  });

  app.delete('/connections/figma', { schema: { summary: "Remove this workspace's own Figma token", response: errors(409), ...MUTATION } }, async (req) => {
    const { store } = of(req);
    const previous = await removeFigmaToken(store).catch(connectFailed);
    if (previous) clearFigmaCacheOfToken(previous);
    await store.audit({ at: new Date().toISOString(), kind: 'connection', ...who(req), summary: 'Figma token removed' });
    return figmaStatus(store);
  });

  app.post('/connections/atlassian/start', { schema: { summary: 'Start connecting Atlassian (Jira and Confluence); returns the consent URL to open', response: errors(409, 422), ...MUTATION } }, async (req, reply) => {
    const { atlassian } = of(req);
    try {
      const { url, state } = atlassian.start(who(req).actor);
      reply.header('set-cookie', stateCookie(state, connect.publicUrl));
      return { url };
    } catch (e) {
      return connectFailed(e);
    }
  });

  app.put<{ Body: { cloudId: string } }>('/connections/atlassian/site', { schema: { summary: 'Choose the Atlassian site the analysis reads', body: atlassianSiteBody, response: errors(400, 409, 422), ...MUTATION } }, async (req) => {
    const { store, atlassian } = of(req);
    try {
      const site = await atlassian.selectSite(req.body.cloudId);
      await store.audit({ at: new Date().toISOString(), kind: 'connection', ...who(req), summary: `Atlassian site changed to ${site.name}` });
      return atlassian.status();
    } catch (e) {
      return connectFailed(e);
    }
  });

  app.delete('/connections/atlassian', { schema: { summary: 'Forget the Atlassian connection (revoke the app in Atlassian account settings too)', response: errors(409), ...MUTATION } }, async (req) => {
    const { store, atlassian } = of(req);
    await atlassian.disconnect().catch(connectFailed);
    await store.audit({ at: new Date().toISOString(), kind: 'connection', ...who(req), summary: 'Atlassian disconnected' });
    return atlassian.status();
  });

  // ------------------------------------------------------------------ demo
  app.get('/demo/scenarios', async () => DEMO_SCENARIOS.map(({ id, title, description }) => ({ id, title, description })));
  app.post<{ Params: { id: string } }>('/demo/scenarios/:id', { schema: { params: idParams, response: errors(400, 404, 422), ...MUTATION } }, async (req) => {
    const { store, engine } = of(req);
    if ((await store.settings()).mode !== 'demo') throw httpError(400, 'Demo scenarios are only available in demo mode');
    if (!DEMO_SCENARIOS.some((x) => x.id === req.params.id)) throw httpError(404, `No demo scenario ${req.params.id}`);
    await engine.applyDemoScenario(req.params.id);
    return engine.analyze(`change: ${req.params.id}`);
  });
  app.post('/demo/reset', { schema: MUTATION }, async (req) => {
    const { engine } = of(req);
    await engine.resetDemo();
    return engine.analyze('demo reset');
  });

  // ------------------------------------------------------------------ webhooks (Jira / Confluence / Figma)
  app.post<{ Params: { source: string } }>('/webhooks/:source', async (req, reply) => {
    const w = of(req);
    const { store, engine, id } = w;
    const secret = process.env.CI_WEBHOOK_SECRET;
    // Without a secret anyone could start analyses (and spend the AI budget): closed in production (T9).
    if (!secret && process.env.NODE_ENV === 'production') throw httpError(503, 'Change notifications are off: set CI_WEBHOOK_SECRET on the server.');
    const given = String(req.headers['x-ci-webhook-secret'] ?? (req.query as Record<string, string>)?.secret ?? '');
    // The global secret serves the first organization only (step 6); another one uses its workspaces' own secrets.
    if (secret && !sameText(given, workspaceWebhookSecret(secret, id)) && !(access.isFirst(w) && sameText(given, secret))) throw httpError(401, 'Invalid webhook secret');
    const s = await store.settings();
    const sources: Record<string, boolean> = { jira: s.schedule.onJiraChange, confluence: s.schedule.onConfluenceChange, figma: s.schedule.onFigmaChange };
    if (!Object.hasOwn(sources, req.params.source)) throw httpError(404, 'Unknown source');
    const enabled = sources[req.params.source];
    await store.audit({ at: new Date().toISOString(), kind: 'webhook', actor: req.params.source, summary: `Change notification from ${req.params.source}${enabled ? '' : ' (ignored by settings)'}` });
    if (enabled && req.params.source === 'figma') {
      // The connector caches Figma responses for rate limits; the change just announced must not be read from it.
      const fileKey = (req.body as { file_key?: unknown } | undefined)?.file_key;
      clearFigmaCache(typeof fileKey === 'string' && fileKey !== '' ? fileKey : undefined);
    }
    if (enabled && !engine.hold) void engine.analyze(`${req.params.source} change`).catch(() => undefined);
    return reply.status(202).send({ accepted: enabled });
  });

  // ------------------------------------------------------------------ live updates (SSE)
  app.get('/events', (req, reply) => {
    const w = of(req);
    const { engine } = w;
    reply.raw.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    // Send the headers now: otherwise they wait for the first event or ping, and the client sees no connection until then.
    reply.raw.flushHeaders();
    // Asked before every message: the person may have left the organization, or switched to another one, since.
    const write = (text: string) => {
      if (access.stillReads(req, w)) return void reply.raw.write(text);
      stop();
      reply.raw.end();
    };
    const send = (event: string) => (data: unknown) => write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    const onAnalysis = send('analysis');
    const onStatus = send('status');
    const onComments = send('comments');
    engine.on('analysis', onAnalysis);
    engine.on('status', onStatus);
    engine.on('comments', onComments);
    const ping = setInterval(() => write(': ping\n\n'), 25_000);
    const stop = () => {
      clearInterval(ping);
      engine.off('analysis', onAnalysis);
      engine.off('status', onStatus);
      engine.off('comments', onComments);
    };
    req.raw.on('close', stop);
  });
}
