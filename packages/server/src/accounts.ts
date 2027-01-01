import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Backend } from './backend.js';
import { ATLASSIAN_AUTH, CALLBACK_PATH, ConnectError, tokenRequest } from './connections.js';
import { httpError } from './http.js';
import { atLeast, type Role } from './roles.js';
import type { SuitePerson } from './suite-login.js';

/**
 * People, organizations and sessions (docs/ACCOUNTS-PLAN.md, docs/ORGANIZATIONS-PLAN.md), kept in the reserved
 * `_platform` space. Login with Atlassian asks only for `read:me`; the token is used once for `/me` and forgotten.
 * The first organization (`homeOrgId`) holds the workspaces that have no organization of their own and the pdi link;
 * an operator of the installation (CI_OPERATOR_EMAILS) opens further ones, each with an invitation for its Owner.
 * A person may belong to several (docs/plan-wielodostepnosc.md): a session works in one of them at a time, with the
 * role the person has in it.
 */
export const LOGIN_COOKIE = 'ci_oauth_login';
export const SESSION_COOKIE = 'ci_session';
export const ATLASSIAN_ME = 'https://api.atlassian.com/me';

const LOGIN_TTL_MS = 10 * 60_000;
const IDLE_MS = 12 * 3_600_000;
const MAX_AGE_MS = 7 * 24 * 3_600_000;
const TOUCH_MS = 60_000;
const INVITE_TTL_MS = 7 * 24 * 3_600_000;

export const ASK_FOR_INVITATION = 'Ask an administrator for an invitation.';
const LOGIN_EXPIRED = 'The login expired. Please log in again.';
const INVITE_GONE = 'This invitation is no longer valid. Ask an administrator for a new one.';
const INVITE_OTHER_EMAIL = 'This invitation is for a different e-mail address. Log in with that Atlassian account or ask for a new invitation.';

export interface Identity {
  /** `suite`: a person from the suite's identity service (docs/SUITE-LOGIN-PLAN.md), without an e-mail (DI3). */
  provider: 'atlassian' | 'suite';
  subject: string;
  name: string;
  email: string;
}

interface User extends Identity {
  id: string;
  createdAt: string;
  lastLoginAt: string;
}
export interface Org {
  id: string;
  name: string;
  createdAt: string;
  /** Alias of the suite organization it is (CI_SUITE_ORGANIZATION for the first one); none = not on the suite. */
  suite?: string;
}
/** What marks the workspace ids of an organization other than the first: its suite alias, else the start of its id. */
export const orgMark = (o: Org) => o.suite ?? o.id.slice(0, 8);
interface Membership {
  userId: string;
  orgId: string;
  role: Role;
}
interface Invitation {
  id: string;
  hash: string;
  role: Role;
  /** The organization it lets into; none = the first one (invitations from before organizations). */
  orgId?: string;
  email: string;
  invitedBy: string;
  createdAt: string;
  expiresAt: string;
}
interface Session {
  hash: string;
  userId: string;
  /** The organization it works in; `init` fills it in for sessions from before there was one. */
  orgId?: string;
  createdAt: string;
  lastSeenAt: string;
}

/** Who a session belongs to, with the role they have now in the organization it works in. */
export interface Account {
  userId: string;
  name: string;
  email: string;
  role: Role;
  orgId: string;
  /** An operator of the installation (CI_OPERATOR_EMAILS): may open organizations. */
  operator: boolean;
  /** The person's id in the suite's identity service, for a person who logged in through the suite (the app switcher). */
  suiteSub?: string;
}

export interface Member {
  id: string;
  name: string;
  email: string;
  role: Role;
  lastLoginAt: string;
}

export type InvitedRole = Exclude<Role, 'owner'>;

/** An open invitation as the API shows it: never the token or its hash. */
export interface InvitationView {
  id: string;
  role: Role;
  email: string;
  invitedBy: string;
  createdAt: string;
  expiresAt: string;
}

/** What `start` remembers about a login until Atlassian sends the browser back. */
interface Pending {
  expiresAt: number;
  bootstrap?: string;
  invite?: string;
}

export interface AccountsConfig {
  enabled: boolean;
  publicUrl: string;
  clientId: string;
  clientSecret: string;
  /** CI_BOOTSTRAP_EMAIL: the Atlassian e-mail of the first Owner. Without it the one-time link from the log is needed. */
  bootstrapEmail?: string;
  /** CI_OPERATOR_EMAILS: Atlassian e-mails of the people who run the installation and open organizations. */
  operatorEmails?: string[];
  /** CI_SUITE_ORGANIZATION: the suite organization the first organization is. */
  suiteOrganization?: string;
  /** The local beta walkthrough moves the clock by days: sessions then do not expire (docs/BETA-LOCAL.md). */
  sessionsNeverExpire?: boolean;
}

const NOT_SUITE_MEMBER = "Your suite account is not a member of the organization that uses DI Definition. Ask your organization's administrator.";
const NO_SUITE_ROLE = 'Your suite account has no role in DI Definition. Ask an administrator to grant you one.';
const SUITE_NOT_SET_UP = 'DI Definition is not set up yet: the first person to log in needs the admin role in the suite. Ask your administrator.';

/** The role a suite role gives here (docs/SUITE-LOGIN-PLAN.md): the strongest one the token lists, or none. */
export function suiteRole(roles: string[]): Exclude<Role, 'owner'> | undefined {
  if (roles.includes('admin')) return 'admin';
  if (roles.includes('editor')) return 'member';
  if (roles.includes('viewer')) return 'viewer';
  return undefined;
}

const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
const token = () => randomBytes(32).toString('base64url');
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const view = ({ id, role, email, invitedBy, createdAt, expiresAt }: Invitation): InvitationView => ({ id, role, email, invitedBy, createdAt, expiresAt });

export class Accounts {
  private users: User[] = [];
  private orgs: Org[] = [];
  private memberships: Membership[] = [];
  private sessions: Session[] = [];
  private invitations: Invitation[] = [];
  /**
   * Operator e-mail → the Atlassian account (`subject`) that first logged in with it (T9, F6). An operator is that
   * account, not whoever has the e-mail later: an e-mail can move to another Atlassian account.
   */
  private operators: Record<string, string> = {};
  private readonly pending = new Map<string, Pending>();
  private readonly bootstrapCode = randomBytes(24).toString('base64url');
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly backend: Backend,
    private readonly cfg: AccountsConfig,
  ) {}

  get enabled() {
    return this.cfg.enabled;
  }

  async init() {
    await this.backend.init();
    this.users = list(await this.backend.read('users.json'));
    this.orgs = list(await this.backend.read('orgs.json'));
    this.memberships = list(await this.backend.read('memberships.json'));
    this.sessions = list(await this.backend.read('sessions.json'));
    this.invitations = list(await this.backend.read('invitations.json'));
    const ops = await this.backend.read('operators.json');
    this.operators = ops && typeof ops === 'object' && !Array.isArray(ops) ? (ops as Record<string, string>) : {};
    await this.linkFirstOrg();
    await this.placeSessions();
  }

  /**
   * The first organization is the suite organization CI_SUITE_ORGANIZATION, for good: with another alias its data would
   * pass to other people, so the server refuses to start instead.
   */
  private async linkFirstOrg() {
    const alias = this.cfg.suiteOrganization;
    const first = this.orgs[0];
    if (!alias || !first || first.suite === alias) return;
    if (first.suite) throw new Error(`CI_SUITE_ORGANIZATION is "${alias}", but this installation's data belongs to the suite organization "${first.suite}". Set it back to "${first.suite}" (docs/plan-wielodostepnosc.md).`);
    if (this.orgs.some((o) => o.suite === alias)) throw new Error(`CI_SUITE_ORGANIZATION is "${alias}", which is already another organization of this installation (docs/plan-wielodostepnosc.md).`);
    first.suite = alias;
    await this.backend.write('orgs.json', this.orgs);
  }

  /** Sessions from before they had an organization work in the only one of their person; with none or several they end. */
  private async placeSessions() {
    if (this.sessions.every((s) => s.orgId)) return;
    this.sessions = this.sessions.flatMap((s) => {
      if (s.orgId) return [s];
      const [only, another] = this.memberships.filter((m) => m.userId === s.userId);
      return only && !another ? [{ ...s, orgId: only.orgId }] : [];
    });
    await this.backend.write('sessions.json', this.sessions);
  }

  /** The first organization of an empty installation. */
  private newFirstOrg(now: string): Org {
    return { id: randomUUID(), name: 'Organization', createdAt: now, ...(this.cfg.suiteOrganization && { suite: this.cfg.suiteOrganization }) };
  }

  private membership(userId: string, orgId: string | undefined) {
    return this.memberships.find((m) => m.userId === userId && m.orgId === orgId);
  }

  /** The organization a login starts in: the first one when the person is in it, else the first they joined. */
  private startOrg(userId: string) {
    return (this.membership(userId, this.homeOrgId) ?? this.memberships.find((m) => m.userId === userId))!.orgId;
  }

  /** Gives the person `role` in `orgId`; their other organizations stay. */
  private setMembership(userId: string, orgId: string, role: Role) {
    const m = this.membership(userId, orgId);
    if (m) m.role = role;
    else this.memberships.push({ userId, orgId, role });
  }

  private async openSession(userId: string, orgId: string, now: string) {
    const id = token();
    this.sessions.push({ hash: sha256(id), userId, orgId, createdAt: now, lastSeenAt: now });
    await this.backend.write('sessions.json', this.sessions);
    return id;
  }

  /** The one-time link for the first Owner, while there is nobody and no CI_BOOTSTRAP_EMAIL. */
  bootstrapLink(): string | undefined {
    if (!this.cfg.enabled || this.cfg.bootstrapEmail || this.users.length) return undefined;
    return `${this.cfg.publicUrl}/api/auth/login?bootstrap=${this.bootstrapCode}`;
  }

  private secure() {
    return this.cfg.publicUrl.startsWith('https://') ? '; Secure' : '';
  }
  loginCookie(value: string, maxAgeSeconds = LOGIN_TTL_MS / 1000) {
    return `${LOGIN_COOKIE}=${value}; Path=${CALLBACK_PATH}; Max-Age=${maxAgeSeconds}; HttpOnly; SameSite=Lax${this.secure()}`;
  }
  sessionCookie(id: string, maxAgeSeconds?: number) {
    return `${SESSION_COOKIE}=${id}; Path=/;${maxAgeSeconds === undefined ? '' : ` Max-Age=${maxAgeSeconds};`} HttpOnly; SameSite=Lax${this.secure()}`;
  }

  /** Where to send the browser, and the cookie that ties the answer to this browser. */
  start(opts: { bootstrap?: string; invite?: string } = {}) {
    const now = Date.now();
    for (const [k, v] of this.pending) if (v.expiresAt < now) this.pending.delete(k);
    const state = token();
    this.pending.set(state, { expiresAt: now + LOGIN_TTL_MS, ...opts });
    const url = new URL(`${ATLASSIAN_AUTH}/authorize`);
    url.search = new URLSearchParams({
      audience: 'api.atlassian.com',
      client_id: this.cfg.clientId,
      scope: 'read:me',
      redirect_uri: this.cfg.publicUrl + CALLBACK_PATH,
      state,
      response_type: 'code',
      prompt: 'consent',
    }).toString();
    return { url: url.toString(), cookie: this.loginCookie(state) };
  }

  issued(state: string | undefined) {
    return !!state && this.pending.has(state);
  }

  /**
   * Finishes a login; returns the new session id and, when an invitation let a new person in, who joined.
   * Errors are ConnectError with a message for the login screen.
   */
  async complete(q: { code?: string; state?: string; error?: string; cookieState?: string }): Promise<{ id: string; joined?: { name: string; role: Role; orgId: string } }> {
    const p = q.state ? this.pending.get(q.state) : undefined;
    if (q.state) this.pending.delete(q.state);
    if (!p || !q.cookieState || !same(q.cookieState, q.state!) || p.expiresAt < Date.now()) throw new ConnectError('login_expired', LOGIN_EXPIRED);
    if (q.error || !q.code) throw new ConnectError('login_denied', 'The login was cancelled at Atlassian.');
    const tokens = await tokenRequest({ grant_type: 'authorization_code', client_id: this.cfg.clientId, client_secret: this.cfg.clientSecret, code: q.code, redirect_uri: this.cfg.publicUrl + CALLBACK_PATH }).catch(() => {
      throw new ConnectError('login_failed', 'Atlassian did not accept the login. Please log in again.');
    });
    const me = await this.fetchMe(tokens.accessToken);
    return this.finish(me, p);
  }

  /**
   * The local beta walkthrough only (docs/BETA-LOCAL.md): logs in as any person without Atlassian, with the same
   * rules as a real login (an invitation, the first Owner, a known person). The server refuses to offer it unless it
   * runs on loopback outside production.
   */
  async devLogin(me: Identity, opts: { invite?: string } = {}) {
    return this.finish(me, { expiresAt: Date.now() + LOGIN_TTL_MS, ...(opts.invite && { invite: opts.invite }) });
  }

  private async finish(me: Identity, p: Pending): Promise<{ id: string; joined?: { name: string; role: Role; orgId: string } }> {
    return this.serial(async () => {
      const now = new Date().toISOString();
      let joined: { name: string; role: Role; orgId: string } | undefined;
      let user = this.users.find((u) => u.provider === 'atlassian' && u.subject === me.subject);
      if (user && this.memberships.some((m) => m.userId === user!.id)) {
        Object.assign(user, { name: me.name, email: me.email, lastLoginAt: now });
      } else if (p.invite && this.orgs.length) {
        const inv = this.redeem(p.invite, me);
        const orgId = inv.orgId && this.orgs.some((o) => o.id === inv.orgId) ? inv.orgId : this.orgs[0]!.id;
        if (user) Object.assign(user, { name: me.name, email: me.email, lastLoginAt: now });
        else this.users.push((user = { id: randomUUID(), ...me, createdAt: now, lastLoginAt: now }));
        this.memberships.push({ userId: user.id, orgId, role: inv.role });
        joined = { name: user.name, role: inv.role, orgId };
        await this.backend.write('invitations.json', this.invitations);
        await this.backend.write('memberships.json', this.memberships);
      } else if (!this.users.length && this.mayBootstrap(me, p.bootstrap)) {
        const org = this.newFirstOrg(now);
        user = { id: randomUUID(), ...me, createdAt: now, lastLoginAt: now };
        this.orgs.push(org);
        this.users.push(user);
        this.memberships.push({ userId: user.id, orgId: org.id, role: 'owner' });
        await this.backend.write('orgs.json', this.orgs);
        await this.backend.write('memberships.json', this.memberships);
      } else {
        throw new ConnectError('not_invited', ASK_FOR_INVITATION);
      }
      await this.backend.write('users.json', this.users);
      // The first account to log in with an operator e-mail becomes that operator for good (F6).
      const opEmail = user.email.trim().toLowerCase();
      if (this.isOperatorEmail(opEmail) && !this.operators[opEmail]) {
        this.operators[opEmail] = user.subject;
        await this.backend.write('operators.json', this.operators);
      }
      return { id: await this.openSession(user.id, this.startOrg(user.id), now), joined };
    });
  }

  /**
   * Logs in a person from the suite (docs/SUITE-LOGIN-PLAN.md, docs/plan-wielodostepnosc.md decisions 1, 2 and 4): a
   * membership in each suite organization of the token where the person has a role here, with the role the token gives
   * now; the memberships and sessions of suite organizations no longer in the token end. `defaultAlias`
   * (CI_SUITE_ORGANIZATION) is the first organization; another alias is the organization with that `suite`, which a
   * person with `admin` sets up at their first login (once the first one exists) and which nobody else can. Owner does
   * not come from the suite: in each organization a person with `admin` becomes Owner when it has none (also the very
   * first login), and stays Owner while the token still says `admin`. The session starts in the first organization when
   * the person is in it, else in their first by alias. Returns the new session id and the organizations set up now;
   * errors are ConnectError with a message for the login screen.
   */
  async suiteLogin(person: SuitePerson, defaultAlias: string): Promise<{ id: string; created: Org[] }> {
    if (!person.organizations.length) throw new ConnectError('not_member', NOT_SUITE_MEMBER);
    const roles = person.organizations.flatMap((alias) => {
      const role = suiteRole(person.roles[alias] ?? []);
      return role ? [{ alias, role }] : [];
    });
    if (!roles.length) throw new ConnectError('no_role', NO_SUITE_ROLE);
    return this.serial(async () => {
      const now = new Date().toISOString();
      const created: Org[] = [];
      let orgsChanged = false;
      const given: { org: Org; role: Exclude<Role, 'owner'> }[] = [];
      // The first organization before the others: an empty installation gets it from its first admin.
      for (const { alias, role } of [...roles].sort((x, y) => Number(y.alias === defaultAlias) - Number(x.alias === defaultAlias))) {
        let org = alias === defaultAlias ? this.orgs[0] : this.orgs.find((o, i) => i > 0 && o.suite === alias);
        if (!org && role === 'admin') {
          if (alias === defaultAlias) {
            this.orgs.push((org = this.newFirstOrg(now)));
            orgsChanged = true;
          } else if (this.orgs.length) {
            this.orgs.push((org = { id: randomUUID(), name: alias, createdAt: now, suite: alias }));
            created.push({ ...org });
            orgsChanged = true;
          }
        }
        if (org) given.push({ org, role });
      }
      if (!given.length) throw new ConnectError('not_set_up', SUITE_NOT_SET_UP);
      if (orgsChanged) await this.backend.write('orgs.json', this.orgs);
      let user = this.users.find((u) => u.provider === 'suite' && u.subject === person.sub);
      if (user) Object.assign(user, { name: person.name, lastLoginAt: now });
      else this.users.push((user = { id: randomUUID(), provider: 'suite', subject: person.sub, name: person.name, email: '', createdAt: now, lastLoginAt: now }));
      const userId = user.id;
      const kept = new Set(given.map((g) => g.org.id));
      // Organizations of the suite (the first one and those with an alias) are the token's to give; others stay.
      const fromSuite = (orgId: string) => orgId === this.homeOrgId || !!this.orgs.find((o) => o.id === orgId)?.suite;
      const gone = new Set(this.memberships.filter((m) => m.userId === userId && fromSuite(m.orgId) && !kept.has(m.orgId)).map((m) => m.orgId));
      this.memberships = this.memberships.filter((m) => !(m.userId === userId && gone.has(m.orgId)));
      for (const { org, role } of given) {
        const current = this.membership(userId, org.id);
        const ownerless = !this.memberships.some((m) => m.orgId === org.id && m.role === 'owner' && m.userId !== userId);
        this.setMembership(userId, org.id, role === 'admin' && (current?.role === 'owner' || ownerless) ? 'owner' : role);
      }
      if (gone.size) {
        this.sessions = this.sessions.filter((x) => !(x.userId === userId && x.orgId && gone.has(x.orgId)));
        await this.backend.write('sessions.json', this.sessions);
      }
      await this.backend.write('users.json', this.users);
      await this.backend.write('memberships.json', this.memberships);
      const home = given.find((g) => g.org.id === this.homeOrgId);
      const start = home ?? [...given].sort((x, y) => (x.org.suite ?? '').localeCompare(y.org.suite ?? ''))[0]!;
      return { id: await this.openSession(userId, start.org.id, now), created };
    });
  }

  /** The organizations of a person, with their role in each: the first one first, then by alias or name. */
  organizationsOf(userId: string): { id: string; name: string; alias?: string; role: Role }[] {
    return this.memberships
      .filter((m) => m.userId === userId)
      .flatMap((m) => {
        const o = this.orgs.find((x) => x.id === m.orgId);
        return o ? [{ id: o.id, name: o.name, ...(o.suite && { alias: o.suite }), role: m.role }] : [];
      })
      .sort((x, y) => Number(y.id === this.homeOrgId) - Number(x.id === this.homeOrgId) || (x.alias ?? x.name).localeCompare(y.alias ?? y.name));
  }

  /**
   * Moves the session to another organization of its person (decision 3); returns that organization with the role
   * there. An organization without a membership, a nonexistent one included, is 403.
   */
  async switchOrg(sessionId: string, orgId: string): Promise<{ id: string; name: string; alias?: string; role: Role }> {
    return this.serial(async () => {
      const s = this.sessions.find((x) => same(x.hash, sha256(sessionId)));
      if (!s) throw httpError(401, 'Log in first.');
      const target = this.organizationsOf(s.userId).find((o) => o.id === orgId);
      if (!target) throw httpError(403, 'You are not a member of this organization.');
      s.orgId = orgId;
      await this.backend.write('sessions.json', this.sessions);
      return target;
    });
  }

  /** Uses up the invitation behind `inviteToken` for this person, or throws the message for the login screen. */
  private redeem(inviteToken: string, me: Identity): Invitation {
    const hash = sha256(inviteToken);
    const inv = this.invitations.find((x) => same(x.hash, hash));
    if (!inv || Date.parse(inv.expiresAt) < Date.now()) throw new ConnectError('invitation_invalid', INVITE_GONE);
    if (inv.email && me.email && inv.email.toLowerCase() !== me.email.toLowerCase()) throw new ConnectError('invitation_email', INVITE_OTHER_EMAIL);
    this.invitations = this.invitations.filter((x) => x !== inv);
    return inv;
  }

  /** The first organization: the one of the installation's own workspaces and of the pdi link. */
  get homeOrgId(): string | undefined {
    return this.orgs[0]?.id;
  }

  /** Every organization, oldest first. */
  allOrgs(): Org[] {
    return this.orgs.map((o) => ({ ...o }));
  }

  org(id: string): Org | undefined {
    const o = this.orgs.find((x) => x.id === id);
    return o && { ...o };
  }

  /** A new, empty organization (an operator opens it; its Owner joins through an invitation). */
  async createOrg(name: string): Promise<Org> {
    return this.serial(async () => {
      if (!this.orgs.length) throw httpError(409, 'Log in as the first Owner before opening more organizations.');
      const org: Org = { id: randomUUID(), name: name.trim().slice(0, 100) || 'Organization', createdAt: new Date().toISOString() };
      this.orgs.push(org);
      await this.backend.write('orgs.json', this.orgs);
      return { ...org };
    });
  }

  /** A new one-time invitation into `orgId` (default: the first organization); the link carries the only copy of its token. */
  async invite(by: string, role: Role, email = '', orgId?: string): Promise<InvitationView & { link: string }> {
    return this.serial(async () => {
      const now = Date.now();
      const secret = token();
      const inv: Invitation = {
        id: randomUUID(),
        hash: sha256(secret),
        role,
        ...(orgId && orgId !== this.homeOrgId && { orgId }),
        email: email.trim(),
        invitedBy: by,
        createdAt: new Date(now).toISOString(),
        expiresAt: new Date(now + INVITE_TTL_MS).toISOString(),
      };
      this.invitations = this.invitations.filter((x) => Date.parse(x.expiresAt) >= now);
      this.invitations.push(inv);
      await this.backend.write('invitations.json', this.invitations);
      return { ...view(inv), link: `${this.cfg.publicUrl}/api/auth/login?invite=${secret}` };
    });
  }

  private orgOfInvitation(inv: Invitation) {
    return inv.orgId ?? this.homeOrgId;
  }

  /** Invitations into `orgId` (default: the first organization) that can still be used, newest first. */
  openInvitations(orgId = this.homeOrgId): InvitationView[] {
    const now = Date.now();
    return this.invitations
      .filter((x) => Date.parse(x.expiresAt) >= now && this.orgOfInvitation(x) === orgId)
      .map(view)
      .reverse();
  }

  /** Revokes an invitation into `orgId` (default: the first organization); returns it. */
  async revoke(id: string, orgId = this.homeOrgId): Promise<InvitationView> {
    return this.serial(async () => {
      const inv = this.invitations.find((x) => x.id === id && this.orgOfInvitation(x) === orgId);
      if (!inv) throw httpError(404, 'No such invitation.');
      this.invitations = this.invitations.filter((x) => x !== inv);
      await this.backend.write('invitations.json', this.invitations);
      return view(inv);
    });
  }

  private mayBootstrap(me: Identity, code: string | undefined) {
    const email = this.cfg.bootstrapEmail?.trim().toLowerCase();
    if (email) return !!me.email && me.email.toLowerCase() === email;
    return !!code && same(code, this.bootstrapCode);
  }

  private async fetchMe(accessToken: string): Promise<Identity> {
    const res = await fetch(ATLASSIAN_ME, { headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' } }).catch(() => undefined);
    const json = (res?.ok ? await res.json().catch(() => undefined) : undefined) as Record<string, unknown> | undefined;
    const subject = typeof json?.account_id === 'string' ? json.account_id.trim() : '';
    if (!subject) throw new ConnectError('login_failed', 'Atlassian did not say who you are. Please log in again.');
    const str = (v: unknown) => (typeof v === 'string' ? v.trim().slice(0, 200) : '');
    return { provider: 'atlassian', subject, name: str(json!.name) || subject, email: str(json!.email) };
  }

  /** The account behind a session id as it is now, without counting as use of the session (an open event stream). */
  current(id: string | undefined): Account | undefined {
    if (!id) return undefined;
    const hash = sha256(id);
    return this.accountOf(this.sessions.find((x) => same(x.hash, hash)));
  }

  private accountOf(s: Session | undefined): Account | undefined {
    if (!s) return undefined;
    const now = Date.now();
    const membership = this.membership(s.userId, s.orgId);
    const user = this.users.find((u) => u.id === s.userId);
    const expired = !this.cfg.sessionsNeverExpire && (now - Date.parse(s.lastSeenAt) > IDLE_MS || now - Date.parse(s.createdAt) > MAX_AGE_MS);
    if (!membership || !user || expired) return undefined;
    return { userId: user.id, name: user.name, email: user.email, role: membership.role, orgId: membership.orgId, operator: this.isOperator(user), ...(user.provider === 'suite' && { suiteSub: user.subject }) };
  }

  /**
   * The account behind a session id, or undefined when it is unknown, expired or its person is no longer in the
   * organization it works in: a session never moves to another organization by itself.
   */
  async session(id: string | undefined): Promise<Account | undefined> {
    if (!id) return undefined;
    const hash = sha256(id);
    const s = this.sessions.find((x) => same(x.hash, hash));
    if (!s) return undefined;
    const now = Date.now();
    const account = this.accountOf(s);
    if (!account) {
      await this.serial(() => this.dropSessions((x) => x === s));
      return undefined;
    }
    if (now - Date.parse(s.lastSeenAt) > TOUCH_MS) {
      s.lastSeenAt = new Date(now).toISOString();
      await this.serial(() => this.backend.write('sessions.json', this.sessions));
    }
    return account;
  }

  private isOperatorEmail(email: string) {
    const e = email.trim().toLowerCase();
    return !!e && (this.cfg.operatorEmails ?? []).some((x) => x.trim().toLowerCase() === e);
  }

  /** An operator: an e-mail in CI_OPERATOR_EMAILS, held by the Atlassian account bound to it at its first login (F6). */
  private isOperator(user: { email: string; subject: string }) {
    const e = user.email.trim().toLowerCase();
    return this.isOperatorEmail(e) && this.operators[e] === user.subject;
  }

  async logout(id: string | undefined) {
    if (!id) return;
    const hash = sha256(id);
    await this.serial(() => this.dropSessions((s) => s.hash === hash));
  }

  /** Adds a person with a role in `orgId` directly, without an invitation (used by tests). */
  async admit(identity: Identity, role: Role, orgId = this.orgs[0]?.id ?? '') {
    return this.serial(async () => {
      const now = new Date().toISOString();
      let user = this.users.find((u) => u.provider === identity.provider && u.subject === identity.subject);
      if (!user) {
        user = { id: randomUUID(), ...identity, createdAt: now, lastLoginAt: '' };
        this.users.push(user);
      }
      this.setMembership(user.id, orgId, role);
      await this.backend.write('users.json', this.users);
      await this.backend.write('memberships.json', this.memberships);
      return user.id;
    });
  }

  /** The people of `orgId` (default: the first organization). */
  members(orgId = this.homeOrgId): Member[] {
    return this.memberships.filter((m) => m.orgId === orgId).flatMap((m) => {
      const u = this.users.find((x) => x.id === m.userId);
      return u ? [{ id: u.id, name: u.name, email: u.email, role: m.role, lastLoginAt: u.lastLoginAt }] : [];
    });
  }

  /** Changes a role in `orgId`; returns the person's name. Admins never touch the Owner role; the last Owner stays. */
  async setRole(actor: Role, id: string, role: Role, orgId = this.homeOrgId) {
    return this.serial(async () => {
      const m = this.checkChange(actor, id, orgId, role);
      m.role = role;
      await this.backend.write('memberships.json', this.memberships);
      return this.users.find((u) => u.id === id)!.name;
    });
  }

  /**
   * Removes a person from `orgId` and ends their sessions in it; returns their name. Their other organizations stay, and
   * the account goes with the last one.
   */
  async remove(actor: Role, id: string, orgId = this.homeOrgId) {
    return this.serial(async () => {
      this.checkChange(actor, id, orgId);
      const name = this.users.find((u) => u.id === id)!.name;
      this.memberships = this.memberships.filter((m) => m.userId !== id || m.orgId !== orgId);
      const elsewhere = this.memberships.some((m) => m.userId === id);
      if (!elsewhere) this.users = this.users.filter((u) => u.id !== id);
      await this.backend.write('memberships.json', this.memberships);
      await this.backend.write('users.json', this.users);
      await this.dropSessions((s) => s.userId === id && (!elsewhere || s.orgId === orgId));
      return name;
    });
  }

  /** What eraseOrg would remove now, without removing it (the operator's dry run). */
  eraseOrgCounts(orgId: string): { people: number; invitations: number } {
    const members = new Set(this.memberships.filter((m) => m.orgId === orgId).map((m) => m.userId));
    const people = [...members].filter((id) => !this.memberships.some((m) => m.userId === id && m.orgId !== orgId)).length;
    return { people, invitations: this.invitations.filter((i) => i.orgId === orgId).length };
  }

  /**
   * Erases an organization's people for good (T7): its memberships, invitations and the organization itself; a person
   * in no other organization is erased with their sessions. The first organization is refused.
   */
  async eraseOrg(orgId: string): Promise<{ people: number; invitations: number }> {
    return this.serial(async () => {
      if (orgId === this.homeOrgId) throw httpError(409, 'The first organization cannot be erased.');
      if (!this.orgs.some((o) => o.id === orgId)) throw httpError(404, 'No such organization.');
      const members = new Set(this.memberships.filter((m) => m.orgId === orgId).map((m) => m.userId));
      this.memberships = this.memberships.filter((m) => m.orgId !== orgId);
      const gone = new Set([...members].filter((id) => !this.memberships.some((m) => m.userId === id)));
      const invitations = this.invitations.filter((i) => i.orgId === orgId).length;
      this.invitations = this.invitations.filter((i) => i.orgId !== orgId);
      this.users = this.users.filter((u) => !gone.has(u.id));
      this.orgs = this.orgs.filter((o) => o.id !== orgId);
      await this.backend.write('memberships.json', this.memberships);
      await this.backend.write('invitations.json', this.invitations);
      await this.backend.write('users.json', this.users);
      await this.backend.write('orgs.json', this.orgs);
      await this.dropSessions((s) => gone.has(s.userId) || s.orgId === orgId);
      return { people: gone.size, invitations };
    });
  }

  private checkChange(actor: Role, id: string, orgId: string | undefined, role?: Role) {
    const m = this.memberships.find((x) => x.userId === id && x.orgId === orgId);
    if (!m || !this.users.some((u) => u.id === id)) throw httpError(404, 'No such member.');
    if (!atLeast(actor, 'owner') && (m.role === 'owner' || role === 'owner')) throw httpError(403, 'Only an Owner can give or take the Owner role.');
    if (m.role === 'owner' && role !== 'owner' && this.memberships.filter((x) => x.orgId === orgId && x.role === 'owner').length === 1) throw httpError(409, 'The organization needs at least one Owner. Make someone else Owner first.');
    return m;
  }

  private async dropSessions(drop: (s: Session) => boolean) {
    const before = this.sessions.length;
    this.sessions = this.sessions.filter((s) => !drop(s));
    if (this.sessions.length !== before) await this.backend.write('sessions.json', this.sessions);
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }
}
