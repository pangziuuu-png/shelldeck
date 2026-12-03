/**
 * Team project sync (pure; no HTTP or SQL here so it can be unit-tested).
 *
 * Model: a project has a monotonically increasing `revision`. Every item (env / connection / console /
 * cert / secret / project meta) records the revision at which it last changed. A client remembers the
 * revision it last synced (`base`).
 *
 *   server item revision > base   -> changed on the server since the client synced
 *   client marks item dirty        -> changed locally
 *   both                          -> conflict, the user picks per item (never auto-merged)
 *
 * Deletes are tombstones (deleted: true) so they propagate instead of coming back on the next sync.
 * Secret values are opaque ciphertext here; only their revisions matter.
 */
export type ItemKind = 'meta' | 'env' | 'conn' | 'console' | 'cert' | 'secret';

export interface ServerItem {
  kind: ItemKind;
  key: string;
  /** Non-secret fields, or ciphertext for kind 'secret'. */
  data: unknown;
  revision: number;
  deleted?: boolean;
  updatedBy?: string;
  updatedAt?: string | Date;
}

export interface ClientItem {
  kind: ItemKind;
  key: string;
  data: unknown;
  /** Changed locally since `base`. */
  dirty?: boolean;
  deleted?: boolean;
}

export interface PushItem extends ClientItem { dirty: true }

export type Resolution = 'mine' | 'theirs';

export interface PlanInput {
  /** Revision the client last synced (0 = never). */
  base: number;
  serverRevision: number;
  server: ServerItem[];
  client: ClientItem[];
  /** Per-item resolutions from the user: key = `${kind}:${key}`. */
  resolutions?: Record<string, Resolution>;
  /** Viewer / no write access: uploads are not allowed. */
  readOnly?: boolean;
}

export interface Change { kind: ItemKind; key: string; data?: unknown; deleted?: boolean; updatedBy?: string; updatedAt?: string | Date }
export interface Conflict { kind: ItemKind; key: string; mine: unknown; theirs: unknown; mineDeleted: boolean; theirsDeleted: boolean; theirsBy?: string; theirsAt?: string | Date }

export interface Plan {
  /** Server changes the client should apply. */
  pull: Change[];
  /** Local changes to upload (empty when readOnly). */
  push: Change[];
  /** Both sides changed the same item and no resolution was given. */
  conflicts: Conflict[];
  /** True when nothing is left to do. */
  upToDate: boolean;
  /** Items blocked because the project is read-only for this member. */
  blocked: Change[];
}

const id = (i: { kind: ItemKind; key: string }) => `${i.kind}:${i.key}`;

export function plan({ base, serverRevision, server, client, resolutions = {}, readOnly = false }: PlanInput): Plan {
  const byId = new Map(server.map((s) => [id(s), s]));
  const clientById = new Map(client.map((c) => [id(c), c]));
  const pull: Change[] = [];
  const push: Change[] = [];
  const conflicts: Conflict[] = [];
  const blocked: Change[] = [];

  for (const s of server) {
    const c = clientById.get(id(s));
    const changedOnServer = s.revision > base;
    const changedLocally = !!c?.dirty;
    if (changedOnServer && changedLocally) {
      const r = resolutions[id(s)];
      if (!r) {
        conflicts.push({ kind: s.kind, key: s.key, mine: c!.data, theirs: s.data, mineDeleted: !!c!.deleted, theirsDeleted: !!s.deleted, theirsBy: s.updatedBy, theirsAt: s.updatedAt });
        continue;
      }
      if (r === 'theirs') pull.push({ kind: s.kind, key: s.key, data: s.data, deleted: s.deleted, updatedBy: s.updatedBy, updatedAt: s.updatedAt });
      else (readOnly ? blocked : push).push({ kind: c!.kind, key: c!.key, data: c!.data, deleted: c!.deleted });
      continue;
    }
    if (changedOnServer) pull.push({ kind: s.kind, key: s.key, data: s.data, deleted: s.deleted, updatedBy: s.updatedBy, updatedAt: s.updatedAt });
    else if (changedLocally) (readOnly ? blocked : push).push({ kind: c!.kind, key: c!.key, data: c!.data, deleted: c!.deleted });
  }
  // Items the client has but the server has never seen.
  for (const c of client) {
    if (byId.has(id(c))) continue;
    if (!c.dirty) continue;        // not dirty and unknown to the server: nothing to do
    if (c.deleted) continue;       // deleted locally and never uploaded: just drop it
    (readOnly ? blocked : push).push({ kind: c.kind, key: c.key, data: c.data });
  }
  return { pull, push, conflicts, blocked, upToDate: !pull.length && !push.length && !conflicts.length && base === serverRevision };
}

/** Summary for the sync dialog ("要上传 2 项 / 要下载 3 项"). */
export function summarize(p: Plan) {
  const count = (list: Change[]) => {
    const out = { added: 0, updated: 0, removed: 0, secrets: 0 };
    for (const c of list) {
      if (c.kind === 'secret') out.secrets++;
      if (c.deleted) out.removed++;
      else out.updated++;
    }
    return out;
  };
  return { pull: count(p.pull), push: count(p.push), conflicts: p.conflicts.length, blocked: p.blocked.length };
}

/**
 * Who may do what in a team (design/v28-team3.html, 权限总表).
 *
 *   viewer  download / update only; local copy is locked
 *   editor  + sync changes back
 *   admin   + manage this team's members in the admin UI; always may upload and export
 *
 * `canUpload` (put a new project into the team) and `canExport` (offline pack) are per-member flags
 * set by an admin, because both let data leave the server's control.
 */
export type Role = 'admin' | 'editor' | 'viewer';
export const ROLES: Role[] = ['admin', 'editor', 'viewer'];
export interface Membership { role: Role; canUpload: boolean; canExport: boolean }

export const canWriteProject = (role: Role, access?: 'read' | 'write') => (access ? access === 'write' : role === 'admin' || role === 'editor');
export const canManageTeam = (role: Role) => role === 'admin';
/** Upload needs write access in the first place: a viewer with the flag set still can't. */
export const canShareProject = (m: Membership) => m.role === 'admin' || (m.role === 'editor' && m.canUpload);
export const canExportProject = (m: Membership) => m.role === 'admin' || m.canExport;
/** Production connection edits: logged for everyone, allowed for everyone who can write (the client
 *  asks for an extra confirmation). */
export const canEditProd = (role: Role, access?: 'read' | 'write') => canWriteProject(role, access);

/** What the client shows under 我的权限 and uses to grey out menu items. */
export function permissions(m: Membership, access?: 'read' | 'write') {
  return {
    role: m.role,
    download: true,
    write: canWriteProject(m.role, access),
    upload: canShareProject(m),
    export: canExportProject(m),
    manage: canManageTeam(m.role),
  };
}

/** Normalise flags on save: admins always have both, viewers can never upload. */
export function normalizeMembership(m: Membership): Membership {
  if (m.role === 'admin') return { role: 'admin', canUpload: true, canExport: true };
  if (m.role === 'viewer') return { role: 'viewer', canUpload: false, canExport: !!m.canExport };
  return { role: 'editor', canUpload: !!m.canUpload, canExport: !!m.canExport };
}
