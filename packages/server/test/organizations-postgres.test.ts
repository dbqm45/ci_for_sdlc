import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { inScope, migrate, MIGRATIONS, PgBackend } from '../src/backend.js';
import { exportStorage, importBackup, sealBackup } from '../src/backup.js';
import { runRestoreCheck } from '../src/backup-run.js';
import { importFiles } from '../src/db-import.js';
import { assignSpaces, FileStorage, PgStorage, Workspaces } from '../src/workspaces.js';
import { loginCfg } from './accounts-helpers.js';
import { dropSchema, freshSchema, TEST_DATABASE_URL } from './pg-schema.js';

/**
 * Organizations in Postgres (docs/plan-wielodostepnosc.md, step 3): the migration of a database from before it, its
 * rollback, the policies, and a backup, a restore and an import with two organizations.
 */
const ACME = '11111111-1111-4111-8111-111111111111';
const GLOBEX = '22222222-2222-4222-8222-222222222222';
const ORGS = [{ id: ACME, name: 'Acme' }, { id: GLOBEX, name: 'Globex' }];
const WORKSPACES = [
  { id: 'web', name: 'Web', createdAt: '2026-11-01T00:00:00.000Z' },
  // Made by a person of the first organization: it names that organization, and its rows still stay where they are.
  { id: 'mobile', name: 'Mobile', createdAt: '2026-11-01T00:00:00.000Z', orgId: ACME },
  { id: 'beta', name: 'Beta', createdAt: '2026-11-01T00:00:00.000Z', orgId: GLOBEX },
];
const ARCHIVED = 'deleted:old-20261101T000000000Z';
const DELETED = [{ id: 'old', name: 'Old', orgId: GLOBEX, archivedAs: ARCHIVED, deletedAt: '2026-11-01T00:00:00.000Z', eraseAfter: '2099-01-01T00:00:00.000Z' }];
const ROLLBACK = readFileSync(new URL('../sql/rollback-organizations.sql', import.meta.url), 'utf8');

let pool: pg.Pool;
let dir: string;

/** What the server before organizations wrote: schema 1, and rows with a workspace only. */
async function before() {
  await pool.query('create table ci_schema_migrations (version integer primary key, applied_at timestamptz not null default now())');
  await pool.query(MIGRATIONS[0]!);
  await pool.query('insert into ci_schema_migrations (version) values (1)');
  const put = async (workspace: string, documents: Record<string, unknown>, audit: string[]) => {
    const c = await pool.connect();
    try {
      await c.query('begin');
      await c.query("select set_config('ci.workspace', $1, true)", [workspace]);
      for (const [name, value] of Object.entries(documents)) await c.query("insert into ci_documents (workspace, name, value, updated_at) values ($1, $2, $3, '2026-11-02T00:00:00.123456Z')", [workspace, name, JSON.stringify(value)]);
      for (const a of audit) await c.query("insert into ci_log_entries (workspace, log, value, at) values ($1, 'audit', $2, '2026-11-02T00:00:00.123456Z')", [workspace, JSON.stringify({ summary: a })]);
      await c.query('commit');
    } finally {
      c.release();
    }
  };
  await put('_platform', { 'orgs.json': ORGS }, []);
  await put('default', { 'workspaces.json': WORKSPACES, 'workspaces-deleted.json': DELETED, 'decisions.json': [{ id: 'd' }] }, ['one']);
  for (const w of ['web', 'mobile']) await put(w, { 'settings.json': { of: w } }, [w]);
  await put('beta', { 'settings.json': { of: 'beta' }, 'decisions.json': { __enc: 1, data: 'sealed "{,}\\' } }, ['b1', 'b2', 'b3']);
  await put(ARCHIVED, { 'settings.json': { of: 'old' } }, ['o1']);
}

/** Every row as each scope shows it, without the organization. */
async function rows(organized: boolean) {
  const out: unknown[] = [];
  for (const workspace of ['_platform', 'default', 'web', 'mobile', 'beta', ARCHIVED]) {
    const organization = organized && ['beta', ARCHIVED].includes(workspace) ? GLOBEX : 'default';
    await inScope(pool, { organization, workspace }, async (c) => {
      out.push((await c.query('select workspace, name, value, updated_at::text from ci_documents order by name')).rows);
      out.push((await c.query('select workspace, log, value, at::text from ci_log_entries order by id')).rows);
    });
  }
  return out;
}

describe.skipIf(!TEST_DATABASE_URL)('organizations in Postgres', () => {
  beforeEach(async () => {
    pool = new pg.Pool({ connectionString: await freshSchema('ci_orgs'), max: 4 });
    dir = mkdtempSync(join(tmpdir(), 'ci-orgs-'));
  });
  afterEach(async () => {
    await pool.end();
    rmSync(dir, { recursive: true, force: true });
    vi.unstubAllGlobals();
  });
  afterAll(async () => {
    if (TEST_DATABASE_URL) await dropSchema('ci_orgs');
  });

  it('PGO-01: the rows from before stay as they are, and those of another organization move to it once', async () => {
    await before();
    const old = await rows(false);
    expect(await migrate(pool)).toBe(1);
    const storage = new PgStorage(pool);
    expect((await assignSpaces(storage)).moved).toEqual({ spaces: 2, documents: 3, entries: 4 });
    expect(await rows(true)).toEqual(old);
    expect(await storage.backend('beta').names()).toEqual({ documents: [], logs: [] });
    expect(await migrate(pool)).toBe(0);
    expect((await assignSpaces(storage)).moved).toEqual({ spaces: 0, documents: 0, entries: 0 });
    expect(await rows(true)).toEqual(old);
  });

  it('PGO-02: the rollback script gives the older schema back with every row, and a later update moves them again', async () => {
    await before();
    const old = await rows(false);
    await migrate(pool);
    await assignSpaces(new PgStorage(pool));
    await pool.query(ROLLBACK);
    expect(await rows(false)).toEqual(old);
    expect((await pool.query("select column_name from information_schema.columns where table_schema = 'ci_orgs' and column_name = 'organization'")).rows).toEqual([]);
    expect(await migrate(pool)).toBe(1);
    expect((await assignSpaces(new PgStorage(pool))).moved).toEqual({ spaces: 2, documents: 3, entries: 4 });
    expect(await rows(true)).toEqual(old);
  });

  it('PGO-03: the policies need both the organization and the workspace, for reading and for writing', async () => {
    await migrate(pool);
    await new PgBackend(pool, 'beta', GLOBEX).write('settings.json', { a: 1 });
    await new PgBackend(pool, 'beta', GLOBEX).append('audit', { n: 1 });
    expect((await pool.query('select * from ci_documents')).rows).toEqual([]);
    for (const scope of [{ organization: 'default', workspace: 'beta' }, { organization: GLOBEX, workspace: 'web' }, { organization: '', workspace: '' }]) {
      await inScope(pool, scope, async (c) => {
        expect((await c.query('select * from ci_documents')).rows).toEqual([]);
        expect((await c.query('select * from ci_log_entries')).rows).toEqual([]);
        expect((await c.query("update ci_documents set value = '{}'")).rowCount).toBe(0);
        expect((await c.query('delete from ci_log_entries')).rowCount).toBe(0);
      });
      await expect(inScope(pool, scope, (c) => c.query("insert into ci_documents (organization, workspace, name, value) values ($1, 'beta', 'x.json', '{}')", [GLOBEX]))).rejects.toThrow(/row-level security/);
      await expect(inScope(pool, scope, (c) => c.query("insert into ci_log_entries (organization, workspace, log, value) values ($1, 'beta', 'audit', '{}')", [GLOBEX]))).rejects.toThrow(/row-level security/);
    }
    // A server from before organizations sets only the workspace: it sees nothing and writes nothing.
    const c = await pool.connect();
    try {
      await c.query('begin');
      await c.query("select set_config('ci.workspace', 'beta', true)");
      expect((await c.query('select * from ci_documents')).rows).toEqual([]);
      await expect(c.query("insert into ci_documents (workspace, name, value) values ('beta', 'y.json', '{}')")).rejects.toThrow(/row-level security/);
    } finally {
      await c.query('rollback');
      c.release();
    }
  });

  it('PGO-04: a backup made before the server moved the rows holds both organizations, and restores each to its own', async () => {
    await before();
    await migrate(pool);
    const secret = 'dummy-backup-key-0123456789abcdef0123456789';
    const backup = await exportStorage(new PgStorage(pool), new Date('2026-12-24T00:00:00Z'));
    expect(backup.spaces.find((s) => s.id === 'beta')).toMatchObject({ documents: { 'settings.json': { of: 'beta' } }, logs: { audit: [{ summary: 'b1' }, { summary: 'b2' }, { summary: 'b3' }] } });
    const full = new PgStorage(pool);
    await expect(importBackup(full, backup)).rejects.toThrow(/already has data/);
    await pool.query('truncate ci_documents, ci_log_entries');
    await runRestoreCheck({ storage: new PgStorage(pool), sealed: sealBackup(backup, secret), secret });
    expect(await new PgBackend(pool, 'beta', GLOBEX).read('settings.json')).toEqual({ of: 'beta' });
    expect(await new PgBackend(pool, 'beta').names()).toEqual({ documents: [], logs: [] });
    expect(await new PgBackend(pool, 'mobile').read('settings.json')).toEqual({ of: 'mobile' });
    // The same on files.
    const files = new FileStorage(dir);
    await runRestoreCheck({ storage: files, sealed: sealBackup(backup, secret), secret });
    expect(await files.backend('beta', GLOBEX).read('settings.json')).toEqual({ of: 'beta' });
    expect(await files.backend('beta').read('settings.json')).toBeUndefined();
  });

  it('PGO-05: db:import brings the organizations along and puts each workspace under its own', async () => {
    const put = (path: string, value: unknown) => {
      mkdirSync(join(dir, path, '..'), { recursive: true });
      writeFileSync(join(dir, path), JSON.stringify(value));
    };
    put('workspaces.json', WORKSPACES);
    put('workspaces/_platform/orgs.json', ORGS);
    for (const w of WORKSPACES) put(`workspaces/${w.id}/settings.json`, { of: w.id });
    expect((await importFiles(dir, pool)).map((r) => r.workspace)).toEqual(['default', 'web', 'mobile', 'beta', '_platform']);
    await expect(importFiles(dir, pool)).rejects.toThrow(/already has data/);
    expect(await new PgBackend(pool, '_platform').read('orgs.json')).toEqual(ORGS);
    expect(await new PgBackend(pool, 'beta', GLOBEX).read('settings.json')).toEqual({ of: 'beta' });
    expect(await new PgBackend(pool, 'mobile').read('settings.json')).toEqual({ of: 'mobile' });
  });

  it.each(['files', 'postgres'] as const)("PGO-06: another organization's workspace is deleted, restored and erased for good in its own scope (%s)", async (kind) => {
    await migrate(pool);
    const storage = kind === 'postgres' ? new PgStorage(pool) : new FileStorage(dir);
    await storage.backend('_platform').init();
    await storage.backend('_platform').write('orgs.json', ORGS);
    const open = async () => {
      const all = new Workspaces(storage, loginCfg, () => undefined);
      await all.init();
      return all;
    };
    const all = await open();
    const w = await all.create('beta~globex', 'Beta', '2026-12-24T00:00:00.000Z', GLOBEX);
    await w.store.audit({ at: '2026-12-24T00:00:00.000Z', kind: 'settings', actor: 'a', summary: 'kept' });
    await storage.backend(w.id, GLOBEX).write('connections.json', { token: 'sealed' });

    const first = (await all.remove(w.id, '2026-12-24T01:00:00.000Z')).archivedTo;
    expect(await storage.archived(first).names()).toEqual({ documents: [], logs: [] });
    expect((await storage.archived(first, GLOBEX).names()).documents, 'the connection goes at once').not.toContain('connections.json');
    // After a restart the deleted workspace is still its organization's.
    const again = await open();
    const restored = await again.restore(first, '2026-12-24T02:00:00.000Z');
    expect((await restored.store.auditLog()).map((e) => e.summary)).toEqual(['kept']);
    expect(await storage.backend(w.id).names()).toEqual({ documents: [], logs: [] });

    const second = (await again.remove(w.id, '2026-12-24T03:00:00.000Z')).archivedTo;
    await again.erase(second);
    expect(await storage.archived(second, GLOBEX).names()).toEqual({ documents: [], logs: [] });
    if (kind === 'files') expect(execFileSync('ls', [join(dir, 'workspaces-deleted')], { encoding: 'utf8' })).toBe('');
  });
});
