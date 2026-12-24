import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Backend } from './backend.js';
import { httpError } from './http.js';

/**
 * The tokens an organization's Admin issues for machines (docs/plan-wielodostepnosc.md, step 6): `read` reads the
 * organization's workspaces through /api (an MCP client, a report), `criteria` gives DI Quality the organization's
 * acceptance criteria (/api/suite/criteria). Kept in the reserved `_platform` space as a SHA-256 hash: the secret is
 * shown once, when the token is issued.
 */
export const TOKEN_SCOPES = ['read', 'criteria'] as const;
export type TokenScope = (typeof TOKEN_SCOPES)[number];
/** What marks a secret as an organization token, so a request with one never reaches the other kinds of tokens. */
export const ORG_TOKEN_PREFIX = 'dit_';
const FILE = 'api-tokens.json';
const MAX_PER_ORG = 50;
const TOUCH_MS = 60_000;

interface Stored {
  id: string;
  orgId: string;
  name: string;
  scope: TokenScope;
  hash: string;
  createdBy: string;
  createdAt: string;
  lastUsedAt?: string;
}
/** A token as the API shows it: never the secret or its hash. */
export type TokenView = Omit<Stored, 'hash' | 'orgId'>;
/** The token a request came with, on `req.orgToken`. */
export interface OrgToken {
  id: string;
  orgId: string;
  name: string;
  scope: TokenScope;
}

const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
const view = ({ id, name, scope, createdBy, createdAt, lastUsedAt }: Stored): TokenView => ({ id, name, scope, createdBy, createdAt, ...(lastUsedAt && { lastUsedAt }) });
export const isOrgToken = (secret: string | undefined): secret is string => !!secret && secret.startsWith(ORG_TOKEN_PREFIX);

export class ApiTokens {
  private tokens: Stored[] = [];
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly backend: Backend) {}

  async init() {
    await this.backend.init();
    const v = await this.backend.read(FILE);
    this.tokens = Array.isArray(v) ? (v as Stored[]) : [];
  }

  list(orgId: string): TokenView[] {
    return this.tokens.filter((t) => t.orgId === orgId).map(view);
  }

  create(orgId: string, name: string, scope: TokenScope, createdBy: string): Promise<{ token: TokenView; secret: string }> {
    return this.serial(async () => {
      if (this.tokens.filter((t) => t.orgId === orgId).length >= MAX_PER_ORG) throw httpError(409, `An organization has at most ${MAX_PER_ORG} tokens. Revoke one first.`);
      const secret = ORG_TOKEN_PREFIX + randomBytes(32).toString('base64url');
      const t: Stored = { id: randomUUID(), orgId, name, scope, hash: sha256(secret), createdBy, createdAt: new Date().toISOString() };
      this.tokens.push(t);
      await this.backend.write(FILE, this.tokens);
      return { token: view(t), secret };
    });
  }

  /** Revokes a token of the organization; another organization's token is a 404, as if it did not exist. */
  revoke(id: string, orgId: string): Promise<TokenView> {
    return this.serial(async () => {
      const t = this.tokens.find((x) => x.id === id && x.orgId === orgId);
      if (!t) throw httpError(404, 'No such token.');
      this.tokens = this.tokens.filter((x) => x !== t);
      await this.backend.write(FILE, this.tokens);
      return view(t);
    });
  }

  /** The token a secret is, if it is one that was issued and not revoked; its last use is kept to the minute. */
  find(secret: string): OrgToken | undefined {
    if (!isOrgToken(secret)) return undefined;
    // The hash of a random 256-bit secret: comparing hashes leaks nothing about the secret through timing.
    const hash = sha256(secret);
    const t = this.tokens.find((x) => x.hash === hash);
    if (!t) return undefined;
    const now = Date.now();
    if (!t.lastUsedAt || now - Date.parse(t.lastUsedAt) > TOUCH_MS) {
      t.lastUsedAt = new Date(now).toISOString();
      void this.serial(() => this.backend.write(FILE, this.tokens)).catch(() => undefined);
    }
    return { id: t.id, orgId: t.orgId, name: t.name, scope: t.scope };
  }

  /** Erases an organization's tokens for good, with its other data (T7). */
  eraseOrg(orgId: string): Promise<number> {
    return this.serial(async () => {
      const before = this.tokens.length;
      this.tokens = this.tokens.filter((t) => t.orgId !== orgId);
      if (this.tokens.length !== before) await this.backend.write(FILE, this.tokens);
      return before - this.tokens.length;
    });
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }
}
