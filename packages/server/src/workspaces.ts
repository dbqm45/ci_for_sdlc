import { mkdir, rename } from 'node:fs/promises';
import { join } from 'node:path';
import type { Pool } from 'pg';
import { DEFAULT_ORGANIZATION, FileBackend, ForeignBackend, PgBackend, moveRows, type Backend } from './backend.js';
import type { AutoCloseSink } from './auto-close.js';
import { AtlassianConnection, type ConnectConfig } from './connections.js';
import { Engine } from './engine.js';
import { WORKSPACE_ID_PATTERN } from './schemas.js';
import { Store, type WorkspaceInfo } from './store.js';
import { DEFAULT_WORKSPACE, type Decision } from '@ci/core';

/**
 * Workspaces (F5, docs/WORKSPACES-F5-PLAN.md): each has its own settings, sources, analysis, decisions, approvals,
 * drift and audit. `default` is the data directory itself, so an existing installation keeps its data; the others
 * live in `<data>/workspaces/<id>/` and are listed in `<data>/workspaces.json` (with `default` only when renamed).
 * A deleted workspace's directory moves to `<data>/workspaces-deleted/<id>-<time>/`: nothing is erased.
 * With CI_DATABASE_URL the same lives in Postgres instead (`PgStorage`), one workspace per `workspace` value. Every
 * space is opened in the scope of its organization (docs/plan-wielodostepnosc.md, decision 10).
 */
export { DEFAULT_WORKSPACE } from '@ci/core';
const WORKSPACE_ID = new RegExp(WORKSPACE_ID_PATTERN);

export interface Workspace {
  id: string;
  name: string;
  store: Store;
  engine: Engine;
  atlassian: AtlassianConnection;
  /** The organization it belongs to (accounts mode, docs/ORGANIZATIONS-PLAN.md); none = the first organization. */
  orgId?: string;
  /** Where its decided A2a steps go besides the log (pdi's registry); set by buildApp. */
  sink?: AutoCloseSink;
  /** D5: where a person's decision or its withdrawal goes besides the store (pdi's registry); set by buildApp. */
  decisionSink?: (decision: Decision) => Promise<void>;
}

/** Rows or files moved from the first organization to the one they belong to. */
export interface Moved {
  documents: number;
  entries: number;
}

/**
 * Where the workspaces keep their state. A space (a workspace, or an archived one) belongs to one organization, and
 * only in that organization's scope is anything found; without one named, the scope is the first organization's.
 */
export interface Storage {
  readonly kind: 'files' | 'postgres';
  backend(id: string, organization?: string): Backend;
  /** Moves a deleted workspace's state aside; returns where it went. */
  archive(id: string, at: string, organization?: string): Promise<string>;
  /** The state of an archived workspace (`archivedAs` as `archive` returned it). */
  archived(archivedAs: string, organization?: string): Backend;
  /** Moves an archived workspace's state back under `id`. */
  unarchive(archivedAs: string, id: string, organization?: string): Promise<void>;
  /** Gives a space to its organization, with what was stored before spaces had one; again changes nothing. */
  assign(space: string, organization: string): Promise<Moved>;
}

/** The platform's own space (accounts, organizations, beta enrollments, usage), kept beside the workspaces. */
export const PLATFORM_SPACE = '_platform';

/** The data of the installation itself, of every organization: only for its accounts and operator, never for a request's workspace. */
export const installationSpace = (storage: Storage): Backend => storage.backend(PLATFORM_SPACE);

const stamp = (at: string) => at.replace(/[-:.]/g, '');

/**
 * JSON files: `default` in the data directory itself, the others in `workspaces/<id>/`. Whose a space is comes from
 * `assign`, called for every listed one at each start.
 */
export class FileStorage implements Storage {
  readonly kind = 'files';
  private readonly owners = new Map<string, string>();
  constructor(private readonly dataDir: string) {}
  private in(space: string, organization: string, dir: string): Backend {
    return (this.owners.get(space) ?? DEFAULT_ORGANIZATION) === organization ? new FileBackend(dir) : new ForeignBackend(space);
  }
  private own(space: string, organization: string) {
    if ((this.owners.get(space) ?? DEFAULT_ORGANIZATION) !== organization) throw new Error(`Workspace ${space} is not this organization's`);
  }
  backend(id: string, organization = DEFAULT_ORGANIZATION) {
    return this.in(id, organization, id === DEFAULT_WORKSPACE ? this.dataDir : join(this.dataDir, 'workspaces', id));
  }
  async archive(id: string, at: string, organization = DEFAULT_ORGANIZATION) {
    this.own(id, organization);
    const to = join('workspaces-deleted', `${id}-${stamp(at)}`);
    await mkdir(join(this.dataDir, 'workspaces-deleted'), { recursive: true });
    await rename(join(this.dataDir, 'workspaces', id), join(this.dataDir, to));
    this.owners.delete(id);
    await this.assign(to, organization);
    return to;
  }
  private archivedDir(archivedAs: string) {
    if (!/^workspaces-deleted\/[^/\\]+$/.test(archivedAs)) throw new Error(`Not an archived workspace: ${archivedAs}`);
    return join(this.dataDir, archivedAs);
  }
  archived(archivedAs: string, organization = DEFAULT_ORGANIZATION) {
    return this.in(archivedAs, organization, this.archivedDir(archivedAs));
  }
  async unarchive(archivedAs: string, id: string, organization = DEFAULT_ORGANIZATION) {
    const from = this.archivedDir(archivedAs);
    this.own(archivedAs, organization);
    await mkdir(join(this.dataDir, 'workspaces'), { recursive: true });
    await rename(from, join(this.dataDir, 'workspaces', id));
    this.owners.delete(archivedAs);
    await this.assign(id, organization);
  }
  async assign(space: string, organization: string) {
    this.owners.set(space, organization);
    return { documents: 0, entries: 0 };
  }
}

/** Postgres (CI_DATABASE_URL): rows of every workspace in the same tables, kept apart by row-level security. */
export class PgStorage implements Storage {
  readonly kind = 'postgres';
  constructor(private readonly pool: Pool) {}
  backend(id: string, organization?: string) {
    return new PgBackend(this.pool, id, organization);
  }
  async archive(id: string, at: string, organization = DEFAULT_ORGANIZATION) {
    const to = `deleted:${id}-${stamp(at)}`;
    await moveRows(this.pool, { organization, workspace: id }, { organization, workspace: to });
    return to;
  }
  archived(archivedAs: string, organization?: string) {
    if (!archivedAs.startsWith('deleted:')) throw new Error(`Not an archived workspace: ${archivedAs}`);
    return new PgBackend(this.pool, archivedAs, organization);
  }
  async unarchive(archivedAs: string, id: string, organization = DEFAULT_ORGANIZATION) {
    this.archived(archivedAs);
    await moveRows(this.pool, { organization, workspace: archivedAs }, { organization, workspace: id });
  }
  async assign(space: string, organization: string) {
    if (organization === DEFAULT_ORGANIZATION) return { documents: 0, entries: 0 };
    return moveRows(this.pool, { organization: DEFAULT_ORGANIZATION, workspace: space }, { organization, workspace: space });
  }
}

/** The organization in the storage of an `orgId`: the first one's data is under `default`, whatever its id. */
const storedOrganization = (orgId: unknown, firstOrgId: string | undefined) => (typeof orgId === 'string' && orgId !== firstOrgId ? orgId : DEFAULT_ORGANIZATION);

const listIn = (v: unknown, name: string): Record<string, unknown>[] => {
  if (v !== undefined && !Array.isArray(v)) throw new Error(`${name} is not a list.`);
  return ((v ?? []) as unknown[]).filter((x): x is Record<string, unknown> => !!x && typeof x === 'object');
};
const firstOrgIn = (orgs: unknown) => {
  const id = listIn(orgs, 'orgs.json')[0]?.id;
  return typeof id === 'string' ? id : undefined;
};
const firstOrgId = async (storage: Storage) => firstOrgIn(await installationSpace(storage).read('orgs.json'));

/** The organization of every listed space, from the stored lists of organizations, workspaces and deleted workspaces. */
export function spaceOwners(lists: { orgs: unknown; workspaces: unknown; deleted?: unknown }): Map<string, string> {
  const first = firstOrgIn(lists.orgs);
  const owners = new Map<string, string>();
  for (const w of listIn(lists.workspaces, 'workspaces.json')) if (typeof w.id === 'string' && w.id !== DEFAULT_WORKSPACE) owners.set(w.id, storedOrganization(w.orgId, first));
  for (const d of listIn(lists.deleted, DELETED_DOC)) if (typeof d.archivedAs === 'string') owners.set(d.archivedAs, storedOrganization(d.orgId, first));
  return owners;
}

/**
 * Gives every listed space to its organization, before anything reads one: at each start and before a backup. What
 * was stored before spaces had an organization moves then, once.
 */
export async function assignSpaces(storage: Storage): Promise<{ owners: Map<string, string>; moved: Moved & { spaces: number } }> {
  const main = storage.backend(DEFAULT_WORKSPACE);
  const owners = spaceOwners({ orgs: await installationSpace(storage).read('orgs.json'), workspaces: await main.read('workspaces.json'), deleted: await main.read(DELETED_DOC) });
  const moved = { spaces: 0, documents: 0, entries: 0 };
  for (const [space, organization] of owners) {
    const m = await storage.assign(space, organization);
    if (m.documents || m.entries) moved.spaces++;
    moved.documents += m.documents;
    moved.entries += m.entries;
  }
  return { owners, moved };
}

/** A deleted workspace, kept for `ERASE_AFTER_DAYS` and then erased for good (T7, docs/DATA-DELETION.md). */
export interface DeletedWorkspace {
  id: string;
  name: string;
  orgId?: string;
  archivedAs: string;
  deletedAt: string;
  eraseAfter: string;
}

/** Days a deleted workspace can still be restored before the hourly job erases it. */
export const ERASE_AFTER_DAYS = 30;
const DELETED_DOC = 'workspaces-deleted.json';

export class WorkspaceExistsError extends Error {}
export class WorkspaceRefusedError extends Error {}

export class Workspaces {
  private readonly byId = new Map<string, Workspace>();
  /** What the last start moved to its organization (`assignSpaces`), for the log. */
  moved: Moved & { spaces: number } = { spaces: 0, documents: 0, entries: 0 };

  /** `setup` wires each workspace (pdi, schedule) as it opens. */
  constructor(
    private readonly storage: Storage,
    private readonly connect: ConnectConfig,
    private readonly setup: (w: Workspace) => void | Promise<void>,
  ) {}

  /** Opens `default` and every listed workspace. */
  async init() {
    this.moved = (await assignSpaces(this.storage)).moved;
    await this.open({ id: DEFAULT_WORKSPACE, name: 'Default', createdAt: '' });
    for (const info of await this.default.store.workspaces()) {
      if (info.id === DEFAULT_WORKSPACE) this.default.name = info.name;
      else if (WORKSPACE_ID.test(info.id)) await this.open(info);
    }
  }

  private async stored(orgId: string | undefined) {
    return storedOrganization(orgId, await firstOrgId(this.storage));
  }

  get default(): Workspace {
    return this.byId.get(DEFAULT_WORKSPACE)!;
  }

  get(id: string): Workspace | undefined {
    return this.byId.get(id);
  }

  all(): Workspace[] {
    return [...this.byId.values()];
  }

  list(): { id: string; name: string }[] {
    return this.all().map(({ id, name }) => ({ id, name }));
  }

  /** A new workspace with the default settings (demo mode), like a fresh installation; `orgId`: its organization. */
  async create(id: string, name: string, at: string, orgId?: string): Promise<Workspace> {
    if (!WORKSPACE_ID.test(id)) throw new Error(`Workspace id must match ${WORKSPACE_ID_PATTERN}`);
    if (this.byId.has(id)) throw new WorkspaceExistsError(`Workspace ${id} already exists`);
    const info: WorkspaceInfo = { id, name: name.trim() || id, createdAt: at, ...(orgId && { orgId }) };
    await this.storage.assign(id, await this.stored(orgId));
    await this.default.store.updateWorkspaces((all) => [...all.filter((w) => w.id !== id), info]);
    return this.open(info);
  }

  /** A new name; the id, and so every address, stays. */
  async rename(id: string, name: string, at: string): Promise<Workspace> {
    const w = this.byId.get(id);
    if (!w) throw new WorkspaceRefusedError(`No workspace ${id}`);
    w.name = name.trim() || id;
    await this.default.store.updateWorkspaces((all) => (all.some((x) => x.id === id) ? all.map((x) => (x.id === id ? { ...x, name: w.name } : x)) : [...all, { id, name: w.name, createdAt: at }]));
    return w;
  }

  /**
   * Stops the workspace, drops its Atlassian connection and moves its data aside, to be erased for good after
   * `ERASE_AFTER_DAYS` (T7); until then `restore` brings it back. `default`, the data directory itself, stays.
   */
  async remove(id: string, at: string): Promise<{ archivedTo: string; eraseAfter: string }> {
    if (id === DEFAULT_WORKSPACE) throw new WorkspaceRefusedError('The default workspace cannot be deleted');
    const w = this.byId.get(id);
    if (!w) throw new WorkspaceRefusedError(`No workspace ${id}`);
    w.engine.stop();
    // The stored refresh token goes now, not with the archive: a deleted workspace keeps no access to the team's site.
    const organization = await this.stored(w.orgId);
    await this.storage.backend(id, organization).remove('connections.json');
    this.byId.delete(id);
    await this.default.store.updateWorkspaces((all) => all.filter((x) => x.id !== id));
    const archivedTo = await this.storage.archive(id, at, organization);
    const eraseAfter = new Date(Date.parse(at) + ERASE_AFTER_DAYS * 86_400_000).toISOString();
    await this.updateDeleted((all) => [...all, { id, name: w.name, ...(w.orgId && { orgId: w.orgId }), archivedAs: archivedTo, deletedAt: at, eraseAfter }]);
    return { archivedTo, eraseAfter };
  }

  /** Deleted workspaces that can still be restored, oldest first. */
  async deleted(): Promise<DeletedWorkspace[]> {
    const v = await this.storage.backend(DEFAULT_WORKSPACE).read(DELETED_DOC);
    return Array.isArray(v) ? (v as DeletedWorkspace[]) : [];
  }

  /** Brings a deleted workspace back under its id (its Atlassian connection has to be made again). */
  async restore(archivedAs: string, at: string): Promise<Workspace> {
    const d = (await this.deleted()).find((x) => x.archivedAs === archivedAs);
    if (!d) throw new WorkspaceRefusedError('No deleted workspace by that name, or it was already erased.');
    if (this.byId.has(d.id)) throw new WorkspaceExistsError(`A workspace ${d.id} exists again; rename or delete it first.`);
    await this.storage.unarchive(archivedAs, d.id, await this.stored(d.orgId));
    await this.updateDeleted((all) => all.filter((x) => x.archivedAs !== archivedAs));
    const info: WorkspaceInfo = { id: d.id, name: d.name, createdAt: at, ...(d.orgId && { orgId: d.orgId }) };
    await this.default.store.updateWorkspaces((all) => [...all.filter((w) => w.id !== d.id), info]);
    return this.open(info);
  }

  /** Erases a deleted workspace for good, before its date. */
  async erase(archivedAs: string): Promise<DeletedWorkspace> {
    const d = (await this.deleted()).find((x) => x.archivedAs === archivedAs);
    if (!d) throw new WorkspaceRefusedError('No deleted workspace by that name, or it was already erased.');
    await this.storage.archived(archivedAs, await this.stored(d.orgId)).erase();
    await this.updateDeleted((all) => all.filter((x) => x.archivedAs !== archivedAs));
    return d;
  }

  /** Erases every deleted workspace past its date (the hourly job); returns what was erased. */
  async purge(now: Date): Promise<DeletedWorkspace[]> {
    const due = (await this.deleted()).filter((d) => Date.parse(d.eraseAfter) <= now.getTime());
    for (const d of due) await this.erase(d.archivedAs);
    return due;
  }

  private deletedQueue: Promise<unknown> = Promise.resolve();
  private updateDeleted(fn: (all: DeletedWorkspace[]) => DeletedWorkspace[]) {
    const run = this.deletedQueue.then(async () => this.storage.backend(DEFAULT_WORKSPACE).write(DELETED_DOC, fn(await this.deleted())));
    this.deletedQueue = run.catch(() => undefined);
    return run;
  }

  private async open(info: WorkspaceInfo): Promise<Workspace> {
    const store = new Store(this.storage.backend(info.id, await this.stored(info.orgId)));
    await store.init();
    const atlassian = new AtlassianConnection(store, this.connect);
    const engine = new Engine(store, this.connect.mode === 'oauth' ? atlassian : undefined);
    const w: Workspace = { id: info.id, name: info.name, store, engine, atlassian, ...(info.orgId && { orgId: info.orgId }) };
    this.byId.set(w.id, w);
    await this.setup(w);
    return w;
  }
}
