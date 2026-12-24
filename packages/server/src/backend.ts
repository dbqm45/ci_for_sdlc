import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { appendFile, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Pool, PoolClient } from 'pg';

/**
 * Where a workspace's state lives (F5, docs/WORKSPACES-F5-PLAN.md, "Postgres"): JSON documents by name, and
 * append-only logs. `Store` keeps the shapes, the encryption and the write queue; a backend only reads and writes.
 * Files (`FileBackend`, the default) or Postgres (`PgBackend`, with CI_DATABASE_URL).
 */
export interface Backend {
  /** Prepares the place (a directory; nothing for Postgres, whose schema `migrate()` creates). */
  init(): Promise<void>;
  /** The document, or `undefined` when there is none; an error when it exists but cannot be read. */
  read(name: string): Promise<unknown>;
  write(name: string, value: unknown): Promise<void>;
  append(log: string, entry: unknown): Promise<void>;
  /** The last `limit` entries of a log, oldest first; an unreadable entry is skipped, not fatal. */
  tail(log: string, limit: number): Promise<unknown[]>;
  /** Every document and log of the workspace (for `db:import`). */
  names(): Promise<{ documents: string[]; logs: string[] }>;
  /** Deletes one document (T7); nothing when there is none. */
  remove(name: string): Promise<void>;
  /** Deletes the entries of a log whose top-level fields equal every field of `match` (T7); returns how many. */
  dropEntries(log: string, match: Record<string, string>): Promise<number>;
  /** Erases every document and log of this space for good (T7). */
  erase(): Promise<void>;
}

const matches = (entry: unknown, match: Record<string, string>) =>
  !!entry && typeof entry === 'object' && Object.entries(match).every(([k, v]) => (entry as Record<string, unknown>)[k] === v);

const isEncrypted = (v: unknown) => !!v && typeof v === 'object' && '__enc' in v;

/** JSON files in a directory, written through a temporary file and a rename; logs as JSON lines (`<log>.jsonl`). */
export class FileBackend implements Backend {
  constructor(readonly dir: string) {}

  async init() {
    await mkdir(this.dir, { recursive: true });
  }

  async read(name: string) {
    let raw: string;
    try {
      raw = await readFile(join(this.dir, name), 'utf8');
    } catch (e) {
      if (e instanceof Error && 'code' in e && e.code === 'ENOENT') return undefined;
      throw e;
    }
    return JSON.parse(raw) as unknown;
  }

  async write(name: string, value: unknown) {
    // Encrypted envelopes stay on one line; plain state is indented for people reading it.
    const body = isEncrypted(value) ? JSON.stringify(value) : JSON.stringify(value, null, 2);
    const p = join(this.dir, name);
    const tmp = `${p}.${randomBytes(6).toString('hex')}.tmp`;
    await writeFile(tmp, body);
    await rename(tmp, p);
  }

  async append(log: string, entry: unknown) {
    await appendFile(join(this.dir, `${log}.jsonl`), JSON.stringify(entry) + '\n');
  }

  async tail(log: string, limit: number) {
    const p = join(this.dir, `${log}.jsonl`);
    if (!existsSync(p)) return [];
    const lines = (await readFile(p, 'utf8')).trim().split('\n').filter(Boolean);
    // Append-only log: one torn or hand-edited line must not hide the rest.
    return lines.slice(-limit).flatMap((l) => {
      try {
        return [JSON.parse(l) as unknown];
      } catch {
        return [];
      }
    });
  }

  async names() {
    const files = existsSync(this.dir) ? await readdir(this.dir, { withFileTypes: true }) : [];
    const plain = files.filter((f) => f.isFile() && !f.name.endsWith('.tmp')).map((f) => f.name);
    return { documents: plain.filter((n) => n.endsWith('.json')), logs: plain.filter((n) => n.endsWith('.jsonl')).map((n) => n.slice(0, -'.jsonl'.length)) };
  }

  async remove(name: string) {
    await rm(join(this.dir, name), { force: true });
  }

  async dropEntries(log: string, match: Record<string, string>) {
    const p = join(this.dir, `${log}.jsonl`);
    if (!existsSync(p)) return 0;
    const lines = (await readFile(p, 'utf8')).split('\n').filter(Boolean);
    const kept = lines.filter((l) => {
      try {
        return !matches(JSON.parse(l), match);
      } catch {
        return true;
      }
    });
    if (kept.length === lines.length) return 0;
    const tmp = `${p}.${randomBytes(6).toString('hex')}.tmp`;
    await writeFile(tmp, kept.map((l) => `${l}\n`).join(''));
    await rename(tmp, p);
    return lines.length - kept.length;
  }

  async erase() {
    await rm(this.dir, { recursive: true, force: true });
  }
}

/** A workspace's files asked for in another organization's scope: nothing is there, and nothing can be written. */
export class ForeignBackend implements Backend {
  constructor(private readonly workspace: string) {}
  private refuse(): never {
    throw new Error(`Workspace ${this.workspace} is not this organization's`);
  }
  async init() {}
  async read() {
    return undefined;
  }
  async write() {
    this.refuse();
  }
  async append() {
    this.refuse();
  }
  async tail() {
    return [];
  }
  async names() {
    return { documents: [], logs: [] };
  }
  async remove() {}
  async dropEntries() {
    return 0;
  }
  async erase() {}
}

/** Where the rows of the installation's first organization are, whatever its id (`Org.id`); others are under their id. */
export const DEFAULT_ORGANIZATION = 'default';

/** What a statement may see: one workspace of one organization. */
export interface Scope {
  organization: string;
  workspace: string;
}

/**
 * Postgres: `ci_documents (organization, workspace, name, value jsonb)` and `ci_log_entries (organization, workspace,
 * log, value jsonb)`. Every statement runs in a transaction that sets `ci.organization` and `ci.workspace`, which the
 * row-level security policies check, so a workspace never reads another's rows, nor its own id's rows of another
 * organization (with a role that is not a superuser and does not bypass RLS).
 */
export class PgBackend implements Backend {
  private readonly scope: Scope;

  constructor(
    private readonly pool: Pool,
    readonly workspace: string,
    organization = DEFAULT_ORGANIZATION,
  ) {
    this.scope = { organization, workspace };
  }

  async init() {}

  /** Runs `fn` in a transaction scoped to this workspace; `$1` and `$2` of its queries are the scope. */
  private async scoped<T>(fn: (c: PoolClient, own: [string, string]) => Promise<T>): Promise<T> {
    return inScope(this.pool, this.scope, (c) => fn(c, [this.scope.organization, this.scope.workspace]));
  }

  async read(name: string) {
    return this.scoped(async (c, own) => {
      const r = await c.query<{ value: unknown }>(`select value from ci_documents where ${OWN} and name = $3`, [...own, name]);
      return r.rows[0]?.value;
    });
  }

  async write(name: string, value: unknown) {
    // A row of the same workspace and name in another organization is not updated: row-level security refuses.
    await this.scoped((c, own) =>
      c.query('insert into ci_documents (organization, workspace, name, value) values ($1, $2, $3, $4) on conflict (workspace, name) do update set value = excluded.value, updated_at = now()', [
        ...own,
        name,
        JSON.stringify(value),
      ]),
    );
  }

  async append(log: string, entry: unknown) {
    await this.scoped((c, own) => c.query('insert into ci_log_entries (organization, workspace, log, value) values ($1, $2, $3, $4)', [...own, log, JSON.stringify(entry)]));
  }

  async tail(log: string, limit: number) {
    return this.scoped(async (c, own) => {
      const r = await c.query<{ value: unknown }>(`select value from (select id, value from ci_log_entries where ${OWN} and log = $3 order by id desc limit $4) t order by id`, [...own, log, limit]);
      return r.rows.map((x) => x.value);
    });
  }

  async names() {
    return this.scoped(async (c, own) => {
      const d = await c.query<{ name: string }>(`select name from ci_documents where ${OWN} order by name`, own);
      const l = await c.query<{ log: string }>(`select distinct log from ci_log_entries where ${OWN} order by log`, own);
      return { documents: d.rows.map((x) => x.name), logs: l.rows.map((x) => x.log) };
    });
  }

  async remove(name: string) {
    await this.scoped((c, own) => c.query(`delete from ci_documents where ${OWN} and name = $3`, [...own, name]));
  }

  async dropEntries(log: string, match: Record<string, string>) {
    return this.scoped(async (c, own) => (await c.query(`delete from ci_log_entries where ${OWN} and log = $3 and value @> $4::jsonb`, [...own, log, JSON.stringify(match)])).rowCount ?? 0);
  }

  async erase() {
    await this.scoped(async (c, own) => {
      await c.query(`delete from ci_documents where ${OWN}`, own);
      await c.query(`delete from ci_log_entries where ${OWN}`, own);
    });
  }
}

const OWN = 'organization = $1 and workspace = $2';
const setScope = (c: PoolClient, s: Scope) => c.query("select set_config('ci.organization', $1, true), set_config('ci.workspace', $2, true)", [s.organization, s.workspace]);

/** A transaction with `ci.organization` and `ci.workspace` set for the row-level security policies. */
export async function inScope<T>(pool: Pool, scope: Scope, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('begin');
    await setScope(c, scope);
    const out = await fn(c);
    await c.query('commit');
    return out;
  } catch (e) {
    await c.query('rollback').catch(() => undefined);
    throw e;
  } finally {
    c.release();
  }
}

/**
 * The schema, applied in order under an advisory lock so two servers starting together do not race. Each entry runs
 * once; `ci_schema_migrations` remembers which did.
 */
export const MIGRATIONS: readonly string[] = [
  `create table ci_documents (
     workspace text not null,
     name text not null,
     value jsonb not null,
     updated_at timestamptz not null default now(),
     primary key (workspace, name)
   );
   create table ci_log_entries (
     id bigserial primary key,
     workspace text not null,
     log text not null,
     value jsonb not null,
     at timestamptz not null default now()
   );
   create index ci_log_entries_tail on ci_log_entries (workspace, log, id);
   alter table ci_documents enable row level security;
   alter table ci_documents force row level security;
   alter table ci_log_entries enable row level security;
   alter table ci_log_entries force row level security;
   create policy ci_documents_workspace on ci_documents
     using (workspace = current_setting('ci.workspace', true))
     with check (workspace = current_setting('ci.workspace', true));
   create policy ci_log_entries_workspace on ci_log_entries
     using (workspace = current_setting('ci.workspace', true))
     with check (workspace = current_setting('ci.workspace', true));`,
  // Organizations (docs/plan-wielodostepnosc.md, step 3). Every row is the first organization's until the server
  // moves the other ones' (`assignSpaces`). Undone by sql/rollback-organizations.sql.
  `alter table ci_documents add column organization text not null default '${DEFAULT_ORGANIZATION}';
   alter table ci_log_entries add column organization text not null default '${DEFAULT_ORGANIZATION}';
   drop policy ci_documents_workspace on ci_documents;
   drop policy ci_log_entries_workspace on ci_log_entries;
   create policy ci_documents_scope on ci_documents
     using (organization = current_setting('ci.organization', true) and workspace = current_setting('ci.workspace', true))
     with check (organization = current_setting('ci.organization', true) and workspace = current_setting('ci.workspace', true));
   create policy ci_log_entries_scope on ci_log_entries
     using (organization = current_setting('ci.organization', true) and workspace = current_setting('ci.workspace', true))
     with check (organization = current_setting('ci.organization', true) and workspace = current_setting('ci.workspace', true));`,
];

const MIGRATION_LOCK = 7_431_205;

/** Brings the schema up to date; returns how many migrations ran. */
export async function migrate(pool: Pool): Promise<number> {
  const c = await pool.connect();
  try {
    await c.query('select pg_advisory_lock($1)', [MIGRATION_LOCK]);
    await c.query('create table if not exists ci_schema_migrations (version integer primary key, applied_at timestamptz not null default now())');
    const done = new Set((await c.query<{ version: number }>('select version from ci_schema_migrations')).rows.map((r) => r.version));
    let ran = 0;
    for (const [i, sql] of MIGRATIONS.entries()) {
      const version = i + 1;
      if (done.has(version)) continue;
      await c.query('begin');
      try {
        await c.query(sql);
        await c.query('insert into ci_schema_migrations (version) values ($1)', [version]);
        await c.query('commit');
        ran++;
      } catch (e) {
        await c.query('rollback');
        throw e;
      }
    }
    return ran;
  } finally {
    await c.query('select pg_advisory_unlock($1)', [MIGRATION_LOCK]).catch(() => undefined);
    c.release();
  }
}

/** Moves the rows of one scope to another (a workspace deleted, restored or given to its organization); returns how many. */
export async function moveRows(pool: Pool, from: Scope, to: Scope): Promise<{ documents: number; entries: number }> {
  // Rows move from one scope to another, which the policies forbid in one statement: they are taken under the old scope
  // and written under the new one, in one transaction, so a failure leaves them where they were.
  return inScope(pool, from, async (c) => {
    const own = [from.organization, from.workspace];
    // As text, so that a time keeps its microseconds and a value its numbers.
    const docs = (await c.query<{ name: string; value: string; at: string }>(`delete from ci_documents where ${OWN} returning name, value::text as value, updated_at::text as at`, own)).rows;
    const logs = (await c.query<{ log: string; value: string; at: string }>(`with d as (delete from ci_log_entries where ${OWN} returning id, log, value, at) select log, value::text as value, at::text as at from d order by id`, own)).rows;
    if (!docs.length && !logs.length) return { documents: 0, entries: 0 };
    await setScope(c, to);
    const columns = (names: string[], list: { value: string; at: string }[]) => [to.organization, to.workspace, names, list.map((x) => x.value), list.map((x) => x.at)];
    const moved = 'from unnest($3::text[], $4::text[], $5::text[]) with ordinality as x(name, value, at, n) order by n';
    await c.query(`insert into ci_documents (organization, workspace, name, value, updated_at) select $1, $2, name, value::jsonb, at::timestamptz ${moved}`, columns(docs.map((d) => d.name), docs));
    await c.query(`insert into ci_log_entries (organization, workspace, log, value, at) select $1, $2, name, value::jsonb, at::timestamptz ${moved}`, columns(logs.map((l) => l.log), logs));
    return { documents: docs.length, entries: logs.length };
  });
}
