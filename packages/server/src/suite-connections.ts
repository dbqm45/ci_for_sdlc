import { figmaStatus, type AtlassianStatus, type ConnectMode } from './connections.js';
import { pdiSignatureProblem } from './pdi.js';
import type { Settings } from './store.js';
import type { Workspace } from './workspaces.js';

/**
 * The connections summary for the suite console (di-contract 0.29.0, `connections-summary.schema.json`): which tools
 * DI Definition reads, in what state, for the suite organization the installation is linked to. DI Definition owns its
 * connections and works without the suite (DS2): the route exists only with CI_SUITE_CONNECTIONS_SECRET, answers only
 * a request signed with it, reads only what is stored here (never calls Atlassian or Figma) and never returns a token,
 * an address with credentials, an e-mail or text from a tool.
 */
export const SUITE_CONNECTIONS_PATH = '/api/suite/connections';
export const ORGANIZATION_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;
const APP_PATTERN = /^[a-z][a-z0-9-]{1,40}$/;
const MIN_SECRET_LENGTH = 32;

/** Requests one client may send per minute (the console polls; a burst is a mistake or an attack). */
export const SUITE_CONNECTIONS_PER_MINUTE = 60;

export type SuiteTool = 'jira' | 'confluence' | 'figma' | 'openapi';
export type ConnectionState = 'connected' | 'not_connected' | 'error' | 'expired';
type ScopeUnit = 'projects' | 'spaces' | 'files' | 'apis';

/** One connection of the answer, as the contract has it. */
export interface SuiteConnection {
  tool: SuiteTool;
  state: ConnectionState;
  scope?: { count: number; unit: ScopeUnit };
  connected_by?: string;
  connected_at?: string;
  last_fetch_at?: string;
  error?: string;
  places: number;
}

export interface ConnectionsSummary {
  app: string;
  organization: string;
  generated_at: string;
  connections: SuiteConnection[];
}

/** The secret from the environment; undefined = the route does not exist. A short one is a configuration error. */
export function suiteConnectionsSecret(env: Record<string, string | undefined> = process.env): string | undefined {
  const secret = env.CI_SUITE_CONNECTIONS_SECRET?.trim();
  if (!secret) return undefined;
  if (secret.length < MIN_SECRET_LENGTH) throw new Error(`CI_SUITE_CONNECTIONS_SECRET must be at least ${MIN_SECRET_LENGTH} characters (e.g. openssl rand -hex 32).`);
  return secret;
}

/**
 * Null when the request is signed with the secret: `X-DI-Signature: v1=<hex HMAC-SHA256(secret, "<timestamp>.<path with
 * query>")>` with `X-DI-Timestamp` within 300 s; else why not, without echoing what was sent. `pathWithQuery` is the URL
 * exactly as received, so a signature for one organization or path does not fit another.
 */
export function suiteSignatureProblem(secret: string, timestamp: string | undefined, pathWithQuery: string, signature: string | undefined, now: Date): string | null {
  const problem = pdiSignatureProblem(secret, timestamp, pathWithQuery, signature, now);
  return problem && problem.replace(/X-PDI-/g, 'X-DI-');
}

/** What one workspace has stored about its sources; read by `readWorkspaceSources`, judged by `placesOf`. */
export interface WorkspaceSources {
  settings: Settings;
  /** Whether its settings may name files on the server (off in accounts mode, so no OpenAPI there). */
  serverFiles: boolean;
  connectMode: ConnectMode;
  /** The stored Atlassian connection (CI_CONNECT_MODE=oauth); `unreadable` when it cannot be decrypted or read. */
  atlassian?: AtlassianStatus | 'unreadable';
  /** When the sources were last read successfully (the last successful analysis). */
  lastFetchAt?: string;
  /** Why the last analysis failed, if it did; only classified here, never passed on. */
  lastError?: string;
  /** Distinct OpenAPI files in the last loaded context. */
  apiFiles?: number;
  /** Whether the workspace has its own Figma token (set by an Admin), which it uses before the server's FIGMA_TOKEN. */
  ownFigma?: boolean;
}

/** One tool in one workspace. */
export interface Place {
  tool: SuiteTool;
  state: ConnectionState;
  scopeKeys?: string[];
  scopeCount?: number;
  connectedBy?: string;
  connectedAt?: string;
  lastFetchAt?: string;
  error?: string;
}

/** Reads what a workspace has stored; no request leaves the server. */
export async function readWorkspaceSources(w: Workspace, connectMode: ConnectMode): Promise<WorkspaceSources> {
  const settings = await w.store.settings();
  const { jira, confluence } = settings.integrations;
  let atlassian: WorkspaceSources['atlassian'];
  if (connectMode === 'oauth' && (jira.enabled || confluence.enabled)) atlassian = await w.atlassian.status().catch(() => 'unreadable' as const);
  const state = w.engine.state;
  const lastFetchAt = state.context?.fetchedAt ?? (await w.store.snapshot().catch(() => null))?.analyzedAt;
  const apiFiles = state.context ? new Set(state.context.documents.flatMap((d) => (d.source === 'api' && d.api ? [d.api.file] : []))).size : undefined;
  const ownFigma = settings.integrations.figma.enabled ? (await figmaStatus(w.store).catch(() => undefined))?.configured : undefined;
  return { settings, serverFiles: w.engine.allowServerFiles, connectMode, atlassian, lastFetchAt, lastError: state.lastError, apiFiles, ownFigma };
}

/** Which tool a failed analysis points at, from its message (connector errors name the tool, its token or its API path). */
const ERROR_OF: Record<SuiteTool, RegExp> = {
  jira: /\bjira\b|JIRA_API_TOKEN|\/rest\/api\//i,
  confluence: /\bconfluence\b|CONFLUENCE_API_TOKEN|\/wiki\//i,
  figma: /\bfigma\b|FIGMA_TOKEN/i,
  openapi: /^API contract:/,
};

/** A fixed text for the console: the HTTP status at most, never the message (it may carry an address or tool content). */
function fetchError(message: string): string {
  const status = /HTTP (\d{3})/.exec(message)?.[1];
  if (status === '401' || status === '403') return `The last fetch was refused (HTTP ${status}): check the token or the consent.`;
  if (status === '429') return 'The last fetch hit the rate limit (HTTP 429).';
  return status ? `The last fetch failed (HTTP ${status}).` : 'The last fetch failed; details are in the workspace.';
}

const NAME_LIMIT = 120;
/** A display name, never an e-mail (DI3). */
const displayName = (name: string | undefined) => {
  const n = name?.trim();
  return n && !n.includes('@') ? n.slice(0, NAME_LIMIT) : undefined;
};

/** An ISO time in the contract's form (seconds, Z); undefined when it is not a time. */
export function contractTime(value: string | undefined): string | undefined {
  const ms = value ? Date.parse(value) : NaN;
  return Number.isNaN(ms) ? undefined : new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** The tools a workspace in live mode has turned on, each with its state. A demo workspace reads no tool. */
export function placesOf(src: WorkspaceSources, env: Record<string, string | undefined> = process.env): Place[] {
  const { settings } = src;
  if (settings.mode !== 'live') return [];
  const { jira, confluence, figma, openapi } = settings.integrations;
  const lastFetchAt = contractTime(src.lastFetchAt);
  const places: Place[] = [];
  const failed = (tool: SuiteTool, p: Place): Place => (p.state === 'connected' && src.lastError && ERROR_OF[tool].test(src.lastError) ? { ...p, state: 'error', error: fetchError(src.lastError) } : p);

  const atlassianPlace = (tool: 'jira' | 'confluence', configured: boolean, tokenSet: boolean, scopeKeys: string[]): Place => {
    const base = { tool, scopeKeys };
    if (src.connectMode === 'token') return failed(tool, configured && tokenSet ? { ...base, state: 'connected', lastFetchAt } : { ...base, state: 'not_connected' });
    const a = src.atlassian;
    if (a === 'unreadable') return { ...base, state: 'error', error: 'The stored Atlassian connection cannot be read on the server.' };
    if (!a?.configured) return { ...base, state: 'error', error: 'The server is missing settings for connecting Atlassian.' };
    if (!a.connectedAt && !a.connected && !a.lastError) return { ...base, state: 'not_connected' };
    const who = { connectedBy: displayName(a.connectedBy), connectedAt: contractTime(a.connectedAt) };
    if (a.lastError) return { ...base, ...who, state: 'expired', lastFetchAt, error: 'The Atlassian consent expired or was revoked: reconnect in Settings → Integrations.' };
    return failed(tool, { ...base, ...who, state: 'connected', lastFetchAt });
  };

  if (jira.enabled) places.push(atlassianPlace('jira', !!jira.baseUrl, !!env.JIRA_API_TOKEN, jira.projectKey ? [jira.projectKey.toUpperCase()] : []));
  if (confluence.enabled) places.push(atlassianPlace('confluence', !!confluence.baseUrl, !!(env.CONFLUENCE_API_TOKEN ?? env.JIRA_API_TOKEN), confluence.spaceKeys));
  if (figma.enabled) places.push(failed('figma', src.ownFigma || env.FIGMA_TOKEN ? { tool: 'figma', state: 'connected', scopeKeys: figma.fileKeys, lastFetchAt } : { tool: 'figma', state: 'not_connected', scopeKeys: figma.fileKeys }));
  if (openapi?.enabled && src.serverFiles) places.push(failed('openapi', { tool: 'openapi', state: openapi.specPath ? 'connected' : 'not_connected', ...(src.apiFiles !== undefined && { scopeCount: src.apiFiles }), lastFetchAt }));
  return places;
}

const UNIT: Record<SuiteTool, ScopeUnit> = { jira: 'projects', confluence: 'spaces', figma: 'files', openapi: 'apis' };
/** Worst first: what the console should show for a tool used in several workspaces. */
const SEVERITY: Record<ConnectionState, number> = { expired: 3, error: 2, connected: 1, not_connected: 0 };
const latest = (xs: (string | undefined)[]) => xs.filter((x): x is string => !!x).sort().at(-1);

/**
 * One connection per tool DI Definition uses, folded across the organization's workspaces: the worst state (with its
 * error), `places` = workspaces where the tool is connected (working or not), the scope as distinct keys, the first
 * connection's person and time and the latest successful fetch.
 */
export function summarizeConnections(workspaces: Place[][], tools: SuiteTool[]): SuiteConnection[] {
  return tools.map((tool) => {
    const all = workspaces.flatMap((ps) => ps.filter((p) => p.tool === tool));
    const used = all.filter((p) => p.state !== 'not_connected');
    if (!used.length) return { tool, state: 'not_connected', places: 0 };
    const worst = used.reduce((a, b) => (SEVERITY[b.state] > SEVERITY[a.state] ? b : a));
    const keys = new Set(used.flatMap((p) => p.scopeKeys ?? []));
    const counted = used.filter((p) => p.scopeCount !== undefined);
    const count = keys.size || counted.reduce((n, p) => n + p.scopeCount!, 0);
    const known = keys.size > 0 || counted.length > 0;
    const first = used.filter((p) => p.connectedAt).sort((a, b) => a.connectedAt!.localeCompare(b.connectedAt!))[0];
    const lastFetch = latest(used.map((p) => p.lastFetchAt));
    return {
      tool,
      state: worst.state,
      ...(known && { scope: { count, unit: UNIT[tool] } }),
      ...(first?.connectedBy && { connected_by: first.connectedBy }),
      ...(first?.connectedAt && { connected_at: first.connectedAt }),
      ...(lastFetch && { last_fetch_at: lastFetch }),
      ...(worst.error && { error: worst.error.slice(0, 200) }),
      places: used.length,
    };
  });
}

/** The tools DI Definition reads: Atlassian and Figma always, OpenAPI files only where settings may name server files. */
export const toolsUsed = (serverFiles: boolean): SuiteTool[] => (serverFiles ? ['jira', 'confluence', 'figma', 'openapi'] : ['jira', 'confluence', 'figma']);

/** The client id of DI Definition in the suite identity service, as the contract's `app`. */
export const suiteAppId = (clientId: string | undefined) => (clientId && APP_PATTERN.test(clientId) ? clientId : 'di-definition');
