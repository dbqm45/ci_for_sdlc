import type { FastifyRequest } from 'fastify';
import type { Accounts } from './accounts.js';
import { SESSION_COOKIE } from './accounts.js';
import { cookieValue } from './connections.js';
import { httpError } from './http.js';
import type { Store } from './store.js';
import type { Workspace, Workspaces } from './workspaces.js';

/**
 * Which workspaces a request may touch (docs/plan-wielodostepnosc.md, decision 10): the one place that compares
 * organizations. A route gets its workspace from `workspace()` or `workspaces()`, never from the list of all of them;
 * that list is for the installation's own work (the operator's routes, jobs, closing). The store checks the
 * organization a second time (`Storage`, row-level security).
 */
export class Access {
  constructor(
    private readonly accounts: Accounts,
    private readonly all: Workspaces,
  ) {}

  /** The organization a workspace belongs to; one without its own belongs to the first. Undefined in token mode. */
  organizationOf(w: Workspace): string | undefined {
    return this.accounts.enabled ? (w.orgId ?? this.accounts.homeOrgId) : undefined;
  }

  /** The organization a request acts for: the person's, an organization token's, or the first one for the installation's tokens. */
  organization(req: FastifyRequest): string | undefined {
    return req.account?.orgId ?? req.orgToken?.orgId ?? this.accounts.homeOrgId;
  }

  /** Whether the workspace is the first organization's (every one in token mode): the pdi link and the suite's model are its own. */
  isFirst(w: Workspace): boolean {
    return !this.accounts.enabled || this.organizationOf(w) === this.accounts.homeOrgId;
  }

  /** Whether the request works in the first organization (always in token mode, and for the installation's tokens). */
  inFirst(req: FastifyRequest): boolean {
    return !this.accounts.enabled || this.organization(req) === this.accounts.homeOrgId;
  }

  /**
   * Token mode sees all. The installation's tokens (CI_ADMIN_TOKEN, CI_READ_TOKEN) are the first organization's
   * (decision 8), an organization token its organization's, a person the one they work in. A request with none of them
   * (a signed webhook) names its workspace itself and its route checks the organization.
   */
  private may(req: FastifyRequest, w: Workspace): boolean {
    if (!this.accounts.enabled) return true;
    if (req.principal === 'read_token' || req.principal === 'admin_token') return this.isFirst(w);
    if (req.orgToken) return this.organizationOf(w) === req.orgToken.orgId;
    return !req.account || this.organizationOf(w) === req.account.orgId;
  }

  /** The workspace `id` for this request; another organization's is a 404 like one that does not exist. */
  workspace(req: FastifyRequest, id: string): Workspace {
    const w = this.all.get(id);
    if (!w || !this.may(req, w)) throw httpError(404, `No workspace ${id}`);
    return w;
  }

  /** Every workspace this request may see. */
  workspaces(req: FastifyRequest): Workspace[] {
    return this.all.all().filter((w) => this.may(req, w));
  }

  /** Every workspace of an organization. */
  workspacesOf(orgId: string | undefined): Workspace[] {
    return this.all.all().filter((w) => this.organizationOf(w) === orgId);
  }

  /** The workspaces pdi's changes are made of: those of the first organization. */
  firstWorkspaces(): Workspace[] {
    return this.all.all().filter((w) => this.isFirst(w));
  }

  /** Whether an open stream of `w` may go on: the workspace is still there and its person still works in its organization. */
  stillReads(req: FastifyRequest, w: Workspace): boolean {
    if (this.all.get(w.id) !== w) return false;
    if (!this.accounts.enabled || !req.account) return true;
    return this.accounts.current(cookieValue(req.headers.cookie, SESSION_COOKIE))?.orgId === this.organizationOf(w);
  }

  /** Whether the request may read what the operator did for the installation: other organizations are named there. */
  seesInstallation(req: FastifyRequest): boolean {
    return !this.accounts.enabled || req.principal === 'admin_token' || !!req.account?.operator;
  }

  /** Where the organization's own events (members, invitations, workspaces) are audited: its first workspace. */
  auditOf(orgId: string | undefined): Store {
    return (this.accounts.enabled && orgId !== this.accounts.homeOrgId ? this.workspacesOf(orgId)[0]?.store : undefined) ?? this.all.default.store;
  }
}
