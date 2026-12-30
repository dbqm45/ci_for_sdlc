import type { AcceptanceStats, AnalysisResult, Approval, Decision, DeepPartial, NewDecision, DriftEvent, ImpactReport, ItemAnalysis, Relation, RequirementItem, Settings, SuiteDecision } from '@ci/core';
import { organizationHeader, type Me, type Organization, type Role } from './lib/account';
import { authStep } from './lib/auth';
import type { ChangeState } from './lib/changes';
import type { SuiteCopyStatus } from './lib/suiteDecisions';
import { DEFAULT_WORKSPACE, apiUrl } from './lib/workspace';
import type { applicationBody, BetaStatus, BetaView, Question, SurveyKind, SurveyState, UsageReport } from './lib/beta';

let workspace = DEFAULT_WORKSPACE;
/** The workspace this page shows (F5); every request of a workspace goes to its routes. */
export const currentWorkspace = () => workspace;
export const setWorkspace = (ws: string) => void (workspace = ws);
/** An API URL of the current workspace (also for the live updates). */
export const workspaceApi = (url: string) => apiUrl(url, workspace);

export type { AnalysisResult, ItemAnalysis, Decision, DriftEvent, ImpactReport };

export interface ItemDetail {
  item: ItemAnalysis;
  source?: RequirementItem;
  children: Pick<ItemAnalysis, 'key' | 'type' | 'title' | 'health' | 'healthStatus' | 'readiness'>[];
  decisions: Decision[];
  /** Superseded and withdrawn versions. */
  decisionHistory: Decision[];
  approval?: Approval;
  drift: DriftEvent[];
  /** AN12: findings proposed from the story's Jira comments; absent until its comments were read. */
  commentFindings?: CommentFindings;
}

/** AN12: a finding the model proposed from one comment, and what a person did with it. */
export interface CommentFinding {
  id: string;
  kind: 'rejected' | 'non_goal' | 'decision';
  text: string;
  source: { kind: 'comment'; ref: string; author: string; at: string; quote: string };
  status: 'proposed' | 'accepted' | 'struck';
  proposedAt: string;
  decidedBy?: { name: string; id?: string };
  decidedAt?: string;
}
export interface CommentFindings {
  readAt?: string;
  error?: string;
  findings: CommentFinding[];
}
export type CommentFindingAction = 'accept' | 'strike' | 'undo';

export interface GraphData {
  center: string;
  nodes: { id: string; kind: string; source?: string; title: string; url?: string }[];
  edges: Relation[];
}

export interface AuditEntry {
  at: string;
  kind: string;
  actor: string;
  summary: string;
  details?: unknown;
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

const TOKEN_KEY = 'ci.adminToken';
/** The token saved for this browser session: the admin token, or the read token when the server asks for one to read. */
export const readToken = () => {
  try {
    return sessionStorage.getItem(TOKEN_KEY) ?? '';
  } catch {
    return '';
  }
};
const saveToken = (t: string) => {
  try {
    if (t) sessionStorage.setItem(TOKEN_KEY, t);
    else sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    /* ignore */
  }
};

/** How Jira and Confluence are reached: an API token from the environment, or a one-click OAuth connection. */
export type ConnectMode = 'token' | 'oauth';

export interface AtlassianSite {
  id: string;
  name: string;
  url: string;
  scopes: string[];
}

/** GET /api/connections → figma: whether the workspace has its own Figma token. Never contains the token. */
export interface FigmaStatus {
  configured: boolean;
  savedAt?: string;
  savedBy?: string;
}

/** GET /api/connections → atlassian. Never contains a token. */
export interface AtlassianStatus {
  mode: ConnectMode;
  configured: boolean;
  missing: string[];
  callbackUrl: string;
  connected: boolean;
  site?: AtlassianSite;
  sites: AtlassianSite[];
  connectedAt?: string;
  connectedBy?: string;
  lastError?: string;
}

/** RFC 9457 problem details returned by the API. */
export interface Problem {
  title?: string;
  status?: number;
  detail?: string;
  errors?: { field: string; message: string }[];
}

/** A non-2xx response; `status` lets callers react (e.g. reload after 412). */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly problem: Problem,
  ) {
    super(problem.detail ?? problem.title ?? `HTTP ${status}`);
    this.name = 'ApiError';
  }
}

/** A readable message for anything caught. */
export const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** The platform's AI as a workspace sees it (T4): set by the operator, with this month's spend against the limit. */
export interface AiPlatformInfo {
  provider: string;
  model: string;
  effort?: string;
  budget?: { month: string; limitUsd?: number; spentUsd: number; exhausted: boolean; unpricedCalls: number };
}

/** A deleted workspace, restorable until `eraseAfter` (T7, GET /api/workspaces-deleted). */
export interface DeletedWorkspace {
  id: string;
  name: string;
  orgId?: string;
  archivedAs: string;
  deletedAt: string;
  eraseAfter: string;
}

/** A workspace's AI spend this month, for the operator (GET /api/ai-budget). */
export interface AiBudgetRow {
  workspace: string;
  name: string;
  orgName?: string;
  month: string;
  limitUsd?: number;
  custom: boolean;
  spentUsd: number;
  calls: number;
  unpricedCalls: number;
  exhausted: boolean;
  removed?: boolean;
}

/** Settings as read, with the ETag to send back as If-Match so concurrent edits are not lost. */
export interface SettingsResponse {
  settings: Settings;
  etag: string;
}

let accounts = false;
let loginNeeded: () => void = () => {};
/** The organization this page shows (accounts mode); every change names it (lib/account.ts organizationHeader). */
let shownOrg: string | undefined;
/** Accounts mode (GET /api/auth/me): people log in, no token is asked for; a lost session shows the login screen. */
export const setAccountsMode = (on: boolean, onLoginNeeded: () => void = () => {}, orgId?: string) => {
  accounts = on;
  loginNeeded = onLoginNeeded;
  shownOrg = on ? orgId : undefined;
};

/** A member of the organization (Settings → Members). Never contains a session. */
export interface Member {
  id: string;
  name: string;
  email: string;
  role: Role;
  lastLoginAt: string;
}

/** An open invitation. Its link is shown once, when it is created. */
export interface Invitation {
  id: string;
  role: Role;
  email: string;
  invitedBy: string;
  createdAt: string;
  expiresAt: string;
}

/** An organization token for machines. Its secret is shown once, when it is created. */
export interface OrgTokenView {
  id: string;
  name: string;
  scope: 'read' | 'criteria';
  createdBy: string;
  createdAt: string;
  lastUsedAt?: string;
}

async function req<T>(method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
  return (await send(method, url, body, headers)).json as T;
}

async function send(method: string, url: string, body?: unknown, headers: Record<string, string> = {}, retried = false): Promise<{ json: unknown; res: Response }> {
  // With a session the server knows who acts; a saved token would only override the person's role.
  const token = accounts ? '' : readToken();
  const res = await fetch(workspaceApi(url), {
    method,
    headers: {
      ...(body !== undefined && { 'content-type': 'application/json' }),
      ...(method !== 'GET' && !accounts && { 'x-ci-actor': encodeURIComponent(currentUser()) }),
      ...(token && { authorization: `Bearer ${token}` }),
      ...organizationHeader(method, shownOrg),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json: unknown = await res.json().catch(() => ({}));
  const step = authStep({ status: res.status, challenge: !!res.headers.get('www-authenticate'), retried, used: token, current: readToken(), accounts });
  if (accounts && res.status === 401) loginNeeded();
  // Another request saved a token while this one waited: try it without asking again.
  if (step === 'retry') return send(method, url, body, headers, true);
  if (step === 'prompt') {
    // The server has CI_ADMIN_TOKEN (changes) or CI_READ_TOKEN (reads) set: ask once per browser session; the token is
    // never written to disk. The admin token also reads.
    const t = window.prompt(`${(json as Problem).detail ?? 'This requires a token.'}\n${method === 'GET' ? 'Read or admin token' : 'Admin token'}:`);
    if (t?.trim()) {
      saveToken(t.trim());
      return send(method, url, body, headers, true);
    }
  }
  if (step === 'forget') saveToken('');
  if (!res.ok) throw new ApiError(res.status, toProblem(json));
  return { json, res };
}

function toProblem(json: unknown): Problem {
  if (!json || typeof json !== 'object') return {};
  const o = json as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === 'string' ? v : undefined);
  return { title: text(o.title), status: typeof o.status === 'number' ? o.status : undefined, detail: text(o.detail) ?? text(o.error), errors: Array.isArray(o.errors) ? (o.errors as Problem['errors']) : undefined };
}

export const api = {
  analysis: () => req<AnalysisResult & { running: boolean; lastReason?: string }>('GET', '/api/analysis'),
  analyze: () => req<AnalysisResult>('POST', '/api/analyze'),
  item: (key: string) => req<ItemDetail>('GET', `/api/items/${encodeURIComponent(key)}`),
  graph: (key: string) => req<GraphData>('GET', `/api/items/${encodeURIComponent(key)}/graph`),
  aiReview: (key: string) => req<{ item: ItemAnalysis; errors: string[] }>('POST', `/api/items/${encodeURIComponent(key)}/ai-review`),
  approve: (key: string, by: string, force?: { reason: string }) => req<AnalysisResult>('POST', `/api/items/${encodeURIComponent(key)}/approve`, { by, ...(force && { force: true, reason: force.reason }) }),
  unapprove: (key: string) => req<AnalysisResult>('DELETE', `/api/items/${encodeURIComponent(key)}/approve`),
  decide: (d: Omit<NewDecision, 'decidedAt'> & { reason?: string }) => req<{ decision: Decision; item: ItemAnalysis }>('POST', '/api/decisions', d),
  /** R1: a question or thought a person adds to a work item; the server takes the author from the session. */
  /** AN12: a person accepts or strikes a finding proposed from the story's comments, or takes that back. */
  decideCommentFinding: (key: string, id: string, action: CommentFindingAction, by: string) =>
    req<{ finding: CommentFinding; commentFindings: CommentFindings }>('POST', `/api/items/${encodeURIComponent(key)}/comment-findings/${encodeURIComponent(id)}`, { action, by }),
  askQuestion: (key: string, text: string, link: string | undefined, by: string) => req<{ item: ItemAnalysis }>('POST', `/api/items/${encodeURIComponent(key)}/questions`, { text, ...(link && { link }), by }),
  /** R1: the Product Owner accepts a question; from then on it counts for readiness. */
  acceptQuestion: (key: string, id: string, by: string) => req<{ item: ItemAnalysis }>('POST', `/api/items/${encodeURIComponent(key)}/questions/${encodeURIComponent(id)}/accept`, { by }),
  /** R2: the author takes, edits or rejects the AI's suggested wording; their own text is kept as written. */
  wording: (key: string, id: string, action: 'accept' | 'edit' | 'reject', text: string | undefined, by: string) =>
    req<{ item: ItemAnalysis }>('POST', `/api/items/${encodeURIComponent(key)}/questions/${encodeURIComponent(id)}/wording`, { action, ...(text !== undefined && { text }), by }),
  /** R4: say an open question is yours too (`mine`), or take it back. */
  meToo: (key: string, findingId: string, mine: boolean, by: string) =>
    req<{ item: ItemAnalysis }>('POST', `/api/items/${encodeURIComponent(key)}/findings/${encodeURIComponent(findingId)}/me-too`, { mine, by }),
  /** R3: merge or decline a proposed group of questions, split one off a merged group, or undo the merge. */
  questionGroup: (key: string, groupId: string, action: 'merge' | 'reject' | 'split' | 'undo', findingId: string | undefined, by: string) =>
    req<{ item: ItemAnalysis }>('POST', `/api/items/${encodeURIComponent(key)}/question-groups/${encodeURIComponent(groupId)}`, { action, ...(findingId && { findingId }), by }),
  /** Withdraws the decision (it stays in history) and re-opens its finding. Returns undefined when the user cancels. */
  reopen: async (id: string) => {
    const reason = window.prompt('Why re-open this decision? (optional, recorded in the audit log)');
    if (reason === null) return undefined;
    return req<AnalysisResult>('DELETE', `/api/decisions/${encodeURIComponent(id)}`, { by: currentUser(), reason: reason.trim() || undefined });
  },
  decisions: () => req<Decision[]>('GET', '/api/decisions'),
  /** A2a: accept, edit or reject an answer found in a source. */
  answer: (key: string, proposalId: string, action: 'accept' | 'edit' | 'reject', answer?: string) =>
    req<{ decision?: Decision; item?: ItemAnalysis }>('POST', `/api/items/${encodeURIComponent(key)}/answers/${encodeURIComponent(proposalId)}`, { action, ...(answer !== undefined && { answer }), by: currentUser() }),
  /** A2a: reopen an auto-closed finding; the proposal counts as rejected. Returns undefined when the user cancels. */
  reopenAutoClosed: async (id: string) => {
    const reason = window.prompt('Why reopen this auto-closed finding? (optional, recorded in the audit log)');
    if (reason === null) return undefined;
    return req<AnalysisResult>('POST', `/api/decisions/${encodeURIComponent(id)}/reopen`, { by: currentUser(), reason: reason.trim() || undefined });
  },
  acceptance: () => req<AcceptanceStats[]>('GET', '/api/decisions/acceptance'),
  /** F5: the workspaces of this installation. */
  workspaces: () => req<{ id: string; name: string }[]>('GET', '/api/workspaces'),
  createWorkspace: (id: string, name: string) => req<{ id: string; name: string }>('POST', '/api/workspaces', { id, name, by: currentUser() }),
  renameWorkspace: (id: string, name: string) => req<{ id: string; name: string }>('PATCH', `/api/workspaces/${encodeURIComponent(id)}`, { name, by: currentUser() }),
  /** Deleting needs the id typed back (`confirm`). */
  deleteWorkspace: (id: string, confirm: string) => req<{ deleted: string; archivedTo: string; eraseAfter: string }>('DELETE', `/api/workspaces/${encodeURIComponent(id)}`, { confirm, by: currentUser() }),
  deletedWorkspaces: () => req<DeletedWorkspace[]>('GET', '/api/workspaces-deleted'),
  restoreWorkspace: (archivedAs: string) => req<{ id: string; name: string }>('POST', '/api/workspaces-deleted/restore', { archivedAs }),
  eraseWorkspace: (archivedAs: string) => req<{ erased: string }>('POST', '/api/workspaces-deleted/erase', { archivedAs }),
  /** Erases an organization for good, on its request; `confirm` is its name typed back. */
  eraseOrg: (orgId: string, confirm: string) => req<{ erased: string; workspaces: number; people: number }>('POST', `/api/orgs/${encodeURIComponent(orgId)}/erase`, { confirm }),
  /** F4: pdi changes (stories labelled `change:CHG-n`) and whether the pdi link is on. */
  changes: () => req<{ pdi: boolean; changes: ChangeState[] }>('GET', '/api/changes'),
  /** D9: decisions taken elsewhere in the suite (copy of pdi's index), of a change and/or matching words. */
  suiteDecisions: (f: { change?: string; q?: string }) => req<SuiteCopyStatus & { decisions: SuiteDecision[] }>('GET', `/api/suite-decisions?${new URLSearchParams(Object.entries(f).filter(([, v]) => !!v) as [string, string][])}`),
  /** F4: ask pdi to decide the approval of a change that is not ready. Returns undefined when the user cancels. */
  requestApproval: async (change: string) => {
    const note = window.prompt(`Ask pdi to approve ${change} for implementation although it is not ready. Why? (optional, shown in pdi's inbox)`);
    if (note === null) return undefined;
    return req<{ event: { id: string } }>('POST', `/api/changes/${encodeURIComponent(change)}/request-approval`, { by: currentUser(), note: note.trim() || undefined });
  },
  impact: (q: string) => req<ImpactReport>('GET', `/api/impact?q=${encodeURIComponent(q)}`),
  drift: () => req<DriftEvent[]>('GET', '/api/drift'),
  history: () => req<HistoryPoint[]>('GET', '/api/history'),
  audit: () => req<AuditEntry[]>('GET', '/api/audit'),
  rules: () => req<{ id: string; name: string; description: string; appliesTo: string[] }[]>('GET', '/api/rules'),
  settings: async () => {
    const { json, res } = await send('GET', '/api/settings');
    return { ...(json as { settings: Settings; secrets: Record<string, boolean>; defaultModels: Record<string, string>; connectMode: ConnectMode; sharedSecrets?: boolean; aiPlatform?: AiPlatformInfo; serverFiles?: boolean; encryptionForced?: boolean; webhooks?: { jira: string; confluence: string; figma: string } }), etag: res.headers.get('etag') ?? '' };
  },
  /** `etag` is the one returned with the settings being edited; a 412 means someone else saved in between. */
  saveSettings: async (patch: DeepPartial<Settings>, etag: string): Promise<SettingsResponse> => {
    const { json, res } = await send('PUT', '/api/settings', patch, etag ? { 'if-match': etag } : {});
    return { settings: (json as { settings: Settings }).settings, etag: res.headers.get('etag') ?? '' };
  },
  testConnections: () => req<Record<string, string>>('POST', '/api/settings/test-connections'),
  connections: () => req<{ mode: ConnectMode; atlassian: AtlassianStatus; figma: FigmaStatus }>('GET', '/api/connections'),
  /** The workspace's own Figma token (Admin); stored encrypted on the server, never sent back. */
  setFigmaToken: (token: string) => req<FigmaStatus>('PUT', '/api/connections/figma', { token }),
  removeFigmaToken: () => req<FigmaStatus>('DELETE', '/api/connections/figma'),
  /** The URL of Atlassian's consent page; the browser goes there and comes back to Settings. */
  connectAtlassian: () => req<{ url: string }>('POST', '/api/connections/atlassian/start'),
  selectAtlassianSite: (cloudId: string) => req<AtlassianStatus>('PUT', '/api/connections/atlassian/site', { cloudId }),
  disconnectAtlassian: () => req<AtlassianStatus>('DELETE', '/api/connections/atlassian'),
  scenarios: () => req<{ id: string; title: string; description: string }[]>('GET', '/api/demo/scenarios'),
  applyScenario: (id: string) => req<AnalysisResult>('POST', `/api/demo/scenarios/${id}`),
  resetDemo: () => req<AnalysisResult>('POST', '/api/demo/reset'),
  me: () => req<Me>('GET', '/api/auth/me'),
  logout: () => send('POST', '/api/auth/logout').then(() => undefined),
  /** Moves this session to another of the person's organizations; the page then loads again (OrganizationSwitcher). */
  switchOrganization: (id: string) => req<Organization>('POST', '/api/session/organization', { organization: id }),
  members: () => req<Member[]>('GET', '/api/members'),
  setRole: (id: string, role: Role) => req<Member>('PATCH', `/api/members/${encodeURIComponent(id)}`, { role }),
  removeMember: (id: string) => send('DELETE', `/api/members/${encodeURIComponent(id)}`).then(() => undefined),
  invitations: () => req<Invitation[]>('GET', '/api/invitations'),
  /** The link is returned only here; only a hash of its token is kept on the server. */
  invite: (role: Role, email: string) => req<Invitation & { link: string }>('POST', '/api/invitations', { role, ...(email.trim() && { email: email.trim() }) }),
  revokeInvitation: (id: string) => send('DELETE', `/api/invitations/${encodeURIComponent(id)}`).then(() => undefined),
  orgTokens: () => req<OrgTokenView[]>('GET', '/api/tokens'),
  createOrgToken: (name: string, scope: OrgTokenView['scope']) => req<{ token: OrgTokenView; secret: string }>('POST', '/api/tokens', { name: name.trim(), scope }),
  revokeOrgToken: (id: string) => send('DELETE', `/api/tokens/${encodeURIComponent(id)}`).then(() => undefined),
  /** Closed beta (docs/BETA-ENROLLMENT-PLAN.md): public, whether teams may apply. */
  betaInfo: () => req<{ open: boolean; weeks: number }>('GET', '/api/beta'),
  applyForBeta: (body: ReturnType<typeof applicationBody>) => req<{ received: true; confirm?: boolean }>('POST', '/api/beta/apply', body),
  /** The link in the confirmation mail (F5). */
  confirmBeta: (token: string) => req<{ confirmed: true }>('POST', '/api/beta/confirm', { token }),
  /** Operator only. */
  betaEnrollments: () => req<BetaEnrollment[]>('GET', '/api/beta/enrollments'),
  aiBudget: () => req<{ provider: string; model: string; defaultLimitUsd?: number; workspaces: AiBudgetRow[] }>('GET', '/api/ai-budget'),
  /** A number of dollars, `null` for no limit, or `'default'`. */
  setAiLimit: (ws: string, limitUsd: number | null | 'default') => req<AiBudgetRow>('PUT', `/api/ai-budget/${encodeURIComponent(ws)}`, { limitUsd }),
  /** The Owner's invitation link is returned only here. */
  approveBeta: (id: string, workspace: { id: string; name?: string }) => req<{ enrollment: BetaEnrollment; invitation: Invitation & { link: string } }>('POST', `/api/beta/enrollments/${encodeURIComponent(id)}/approve`, { workspace }),
  rejectBeta: (id: string, note: string) => req<BetaEnrollment>('POST', `/api/beta/enrollments/${encodeURIComponent(id)}/reject`, note.trim() ? { note: note.trim() } : {}),
  /** The surveys of the person's beta team; open ones carry their questions. */
  betaSurveys: () => req<SurveyState[]>('GET', '/api/beta/surveys'),
  answerSurvey: (id: string, answers: Record<string, string | number | string[]>) => req<{ survey: string; at: string; beta: BetaView }>('POST', `/api/beta/surveys/${encodeURIComponent(id)}/answers`, { answers }),
  /** Operator only: every survey with its questions, for the preview. */
  surveyDefinitions: () => req<{ kind: SurveyKind; title: string; minutes: number; version: number; questions: Question[] }[]>('GET', '/api/beta/survey-definitions'),
  /** Operator only: every answer of one team. */
  betaAnswers: (enrollmentId: string) => req<unknown[]>('GET', `/api/beta/enrollments/${encodeURIComponent(enrollmentId)}/answers`),
  /** Operator: move the end of a team's beta. */
  extendBeta: (id: string, days: number, reason: string) => req<BetaEnrollment>('POST', `/api/beta/enrollments/${encodeURIComponent(id)}/extend`, { days, ...(reason.trim() && { reason: reason.trim() }) }),
  /** Operator: hold off a team's pause (a paused team resumes at once). */
  graceBeta: (id: string, days: number, reason: string) => req<BetaEnrollment>('POST', `/api/beta/enrollments/${encodeURIComponent(id)}/grace`, { days, ...(reason.trim() && { reason: reason.trim() }) }),
  /** Operator: a team's usage measures (T8). */
  betaUsage: (id: string) => req<{ measurement: boolean; report: UsageReport | null }>('GET', `/api/beta/enrollments/${encodeURIComponent(id)}/usage`),
  /** The team's Admin: usage measurement on or off. */
  setBetaMeasurement: (on: boolean) => req<{ measurement: boolean }>('PUT', '/api/beta/measurement', { on }),
  reinviteBeta: (id: string) => req<{ enrollment: BetaEnrollment; invitation: Invitation & { link: string } }>('POST', `/api/beta/enrollments/${encodeURIComponent(id)}/reinvite`),
};

/** A beta application and what became of it (operator panel). */
export interface BetaEnrollment extends BetaView {
  id: string;
  /** The organization opened on approval. */
  orgId?: string;
  application: {
    org: string;
    team: string;
    contactName: string;
    contactEmail: string;
    contactRole?: string;
    writers: number;
    builders: number;
    sources: string[];
    realData: string;
    reference?: string;
  };
  appliedAt: string;
  workspace?: string;
  invitedAt?: string;
  history: { at: string; status: BetaStatus; by: string; note?: string }[];
  surveySlots?: { id: string; state: 'upcoming' | 'open' | 'answered'; dueAt: string }[];
}

/** Where the browser goes to log in; an invitation token rides along. */
/** Login through the suite's identity service (docs/SUITE-LOGIN-PLAN.md). */
export const SUITE_LOGIN_URL = '/api/auth/suite/login';
export const loginUrl = (invite?: string) => `/api/auth/login${invite ? `?invite=${encodeURIComponent(invite)}` : ''}`;

const USER_KEY = 'ci.user';
export function currentUser(): string {
  try {
    return localStorage.getItem(USER_KEY) || 'Product Owner';
  } catch {
    return 'Product Owner';
  }
}
export function setCurrentUser(name: string) {
  try {
    localStorage.setItem(USER_KEY, name);
  } catch {
    /* ignore */
  }
}
