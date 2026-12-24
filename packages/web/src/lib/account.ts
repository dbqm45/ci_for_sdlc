import type { BetaView } from './beta';
/** Roles in the organization (docs/ACCOUNTS-PLAN.md), strongest first. */
export type Role = 'owner' | 'admin' | 'member' | 'viewer';
export const ROLES: readonly Role[] = ['owner', 'admin', 'member', 'viewer'];

const RANK: Record<Role, number> = { viewer: 0, member: 1, admin: 2, owner: 3 };
export const atLeast = (role: Role, need: Role) => RANK[role] >= RANK[need];

export interface User {
  id: string;
  name: string;
  email: string;
  role: Role;
  /** An operator of the installation: may open organizations (docs/ORGANIZATIONS-PLAN.md). */
  operator?: boolean;
}

/** One organization of the person, with their role in it. */
export interface Organization {
  id: string;
  name: string;
  /** The suite's alias (organization claim), for an organization of the suite. */
  alias?: string;
  role: Role;
}

/** GET /api/auth/me: how this server authorizes, and who is logged in (accounts mode). */
export interface Me {
  mode: 'token' | 'accounts';
  user: User | null;
  /** The person's organization (accounts mode): the one this session shows. */
  org?: { id: string; name: string } | null;
  /** Every organization of the person, the home one first (docs/plan-wielodostepnosc.md, step 7). */
  organizations?: Organization[];
  /** The workspace the app opens on: `default` when the person sees it, else their organization's first. */
  home?: string | null;
  /** The organization's closed beta, if it takes part (docs/BETA-ENROLLMENT-PLAN.md). */
  beta?: BetaView | null;
  /** The server also logs people in through the suite's identity service (docs/SUITE-LOGIN-PLAN.md). */
  suiteLogin?: boolean;
  /** The local beta walkthrough (CI_BETA_LOCAL=1, docs/BETA-LOCAL.md): how far the clock was moved. */
  local?: { offsetDays: number; now: string };
}

/**
 * The workspace to switch to once the person is known: their `home` when the address names none and the current one
 * is not it (a person of another organization does not see `default`); undefined = stay.
 */
export const startWorkspace = (me: Me | undefined, addressWorkspace: string | undefined, current: string): string | undefined =>
  me?.home && !addressWorkspace && me.home !== current ? me.home : undefined;

export const roleLabel = (role: Role) => role[0]!.toUpperCase() + role.slice(1);

/** Accounts mode without a session: show the login screen instead of the app. */
export const showLogin = (me: Me | undefined) => me?.mode === 'accounts' && !me.user;

/** Why a button needing `need` is disabled for this person; undefined when it is not (always in token mode). */
export function disabledReason(me: Me | undefined, need: Role): string | undefined {
  if (me?.mode !== 'accounts' || !me.user || atLeast(me.user.role, need)) return undefined;
  return `Needs the ${roleLabel(need)} role`;
}

/** The login screen offers "Log in with the suite" beside Atlassian. */
export const offersSuiteLogin = (me: Me | undefined) => me?.mode === 'accounts' && me.suiteLogin === true;

/** The message the server put in the address after a refused login (`?login_error=…`). */
export const loginErrorFrom = (search: string) => new URLSearchParams(search).get('login_error') ?? '';

/** The roles this person may give: an Admin every role but Owner, the Owner all. */
export const assignableRoles = (actor: Role): Role[] => (actor === 'owner' ? [...ROLES] : actor === 'admin' ? ROLES.filter((r) => r !== 'owner') : []);

/** Whether this person may change or remove a member with `role`. */
export const canManage = (actor: Role, role: Role) => atLeast(actor, 'admin') && (actor === 'owner' || role !== 'owner');

/** The organizations the header switcher offers: none unless the person is logged in and belongs to two or more. */
export const switchableOrganizations = (me: Me | undefined): Organization[] =>
  me?.mode === 'accounts' && me.user && (me.organizations?.length ?? 0) >= 2 ? me.organizations! : [];

/**
 * The header a change carries: the organization the page shows. After a switch in another tab the server refuses the
 * change (409) instead of applying it to the other organization; the value never chooses one.
 */
export const organizationHeader = (method: string, orgId: string | undefined): Record<string, string> =>
  method !== 'GET' && orgId ? { 'x-ci-organization': orgId } : {};

/** An organization in the switcher: its name, with the suite alias when that differs. */
export const orgLabel = (o: Organization) => (o.alias && o.alias !== o.name ? `${o.name} (${o.alias})` : o.name);
