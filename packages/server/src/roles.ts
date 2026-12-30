/** Roles in the organization (docs/ACCOUNTS-PLAN.md), strongest last. */
export type Role = 'owner' | 'admin' | 'member' | 'viewer';
export const ROLES: Role[] = ['owner', 'admin', 'member', 'viewer'];

const RANK: Record<Role, number> = { viewer: 0, member: 1, admin: 2, owner: 3 };
export const atLeast = (role: Role, need: Role) => RANK[role] >= RANK[need];

/**
 * The least role each state-changing route needs, by method and path after `/api` or `/api/w/<ws>`.
 * `:x` matches one segment. A route that changes state and is not listed needs Owner; reads need Viewer.
 */
const ROUTE_ROLES: Record<string, Role> = {
  // A read sent as POST (its body is a whole task): anyone who reads may check a task before work; nothing is stored.
  'POST /check': 'viewer',
  // Member: analysis, decisions, approvals, answers.
  'POST /analyze': 'member',
  'POST /items/:key/ai-review': 'member',
  'POST /items/:key/approve': 'member',
  'DELETE /items/:key/approve': 'member',
  'POST /decisions': 'member',
  'DELETE /decisions/:id': 'member',
  'POST /decisions/:id/reopen': 'member',
  'POST /items/:key/answers/:proposalId': 'member',
  // R1: anyone on the team asks; accepting a question for readiness is the Product Owner's call (Admin here).
  'POST /items/:key/questions': 'member',
  'POST /items/:key/questions/:id/accept': 'admin',
  // R2: the author decides how their question is worded (or an Admin, checked by the route).
  'POST /items/:key/questions/:id/wording': 'member',
  // R3: anyone on the team merges, declines, splits or undoes a group of questions (each change audited).
  'POST /items/:key/question-groups/:groupId': 'member',
  // R4: anyone says an open question is theirs too (a count of people, never a ranking).
  'POST /items/:key/findings/:findingId/me-too': 'member',
  // AN12: a Member (the suite's editor) accepts or strikes a finding proposed from the story's comments; a person only.
  'POST /items/:key/comment-findings/:id': 'member',
  'POST /changes/:change/request-approval': 'member',
  // D9: anyone on the team refreshes the read-only copy of the suite decisions from pdi.
  'POST /suite-decisions/refresh': 'member',
  // Admin: settings, connections, demo data, workspaces, members.
  'PUT /settings': 'admin',
  'POST /settings/test-connections': 'admin',
  'POST /connections/atlassian/start': 'admin',
  'PUT /connections/atlassian/site': 'admin',
  'DELETE /connections/atlassian': 'admin',
  'PUT /connections/figma': 'admin',
  'DELETE /connections/figma': 'admin',
  'POST /demo/scenarios/:id': 'admin',
  'POST /demo/reset': 'admin',
  'POST /workspaces': 'admin',
  'PATCH /workspaces/:ws': 'admin',
  'DELETE /workspaces/:ws': 'admin',
  'GET /members': 'admin',
  'PATCH /members/:id': 'admin',
  'DELETE /members/:id': 'admin',
  'GET /invitations': 'admin',
  'POST /invitations': 'admin',
  'DELETE /invitations/:id': 'admin',
  'GET /tokens': 'admin',
  'POST /tokens': 'admin',
  'DELETE /tokens/:id': 'admin',
  // An operator of the installation (checked by the route itself: CI_OPERATOR_EMAILS, not a role).
  'POST /orgs': 'viewer',
  'POST /beta/enrollments/:id/approve': 'viewer',
  'POST /beta/enrollments/:id/reject': 'viewer',
  'POST /beta/enrollments/:id/reinvite': 'viewer',
  'POST /beta/enrollments/:id/extend': 'viewer',
  'POST /beta/enrollments/:id/grace': 'viewer',
  'PUT /ai-budget/:ws': 'viewer',
  'POST /workspaces-deleted/restore': 'viewer',
  'POST /workspaces-deleted/erase': 'viewer',
  'POST /orgs/:id/erase': 'viewer',
  // Public: the beta form's confirmation link (F5); the guard lets it through without a session.
  'POST /beta/confirm': 'viewer',
  // A beta team's Admin switches usage measurement (T8).
  'PUT /beta/measurement': 'admin',
  // A person of a beta team answers its surveys, whatever their role.
  'POST /beta/surveys/:id/answers': 'viewer',
  // Public: the beta application form (the guard lets it through without a session or token, see http.ts).
  'POST /beta/apply': 'viewer',
  // Anyone logged in.
  'POST /auth/logout': 'viewer',
  'POST /session/organization': 'viewer',
};

const TABLE = Object.entries(ROUTE_ROLES).map(([k, role]) => {
  const [method, path] = k.split(' ') as [string, string];
  return { method, segments: path.split('/').filter(Boolean), role };
});

/** The path inside a workspace: `/api/w/team-a/items?x` → `items`. */
function segmentsOf(url: string) {
  const path = url.split('?')[0]!;
  const rest = /^\/api\/w\/[^/]+(\/.*)?$/.exec(path)?.[1] ?? (path.startsWith('/api') ? path.slice(4) : path);
  return rest.split('/').filter(Boolean);
}

/** The role listed for this route, or undefined. Works with request URLs and with OpenAPI paths (`{id}`). */
export function explicitRole(method: string, url: string): Role | undefined {
  const segs = segmentsOf(url);
  const m = method.toUpperCase();
  return TABLE.find((r) => r.method === m && r.segments.length === segs.length && r.segments.every((s, i) => (s.startsWith(':') ? segs[i] !== '' : s === segs[i])))?.role;
}

export function requiredRole(method: string, url: string): Role {
  return explicitRole(method, url) ?? (method === 'GET' || method === 'HEAD' ? 'viewer' : 'owner');
}
