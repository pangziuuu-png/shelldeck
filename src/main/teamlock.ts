import type { AppData, Project } from './types';

/**
 * What a team project allows on this machine (design/v28-team3.html, 权限总表).
 *
 *   readOnly  the member is 只读 (or the project is read-only for them): connect and use it, but no
 *             local edits — they could never be synced back and the next update would overwrite them.
 *   revoked   the member was removed from the team / the project was taken down (下架). Seen the next
 *             time the client signs in or refreshes. The project is locked: no connecting, no export.
 *             The user can still remove it from this machine. Unlocks by itself if access comes back.
 *   deleted   an admin deleted the project (it's in the server's 回收站). The local copy is NOT
 *             locked: it may be the only up-to-date copy left. The user chooses: wait for a restore,
 *             重新上传到团队, or 转为我的项目 (detachProject).
 *
 * Personal projects are never affected. A team project the user hasn't been online for simply keeps
 * its last known state: offline use is a feature, and the client can't learn about changes until then.
 */
export interface TeamLink {
  teamId: string;
  teamProjectId: string;
  base: number;
  synced: Record<string, string>;
  readOnly?: boolean;
  lastSyncAt?: number;
  teamName?: string;
  /** Set when the server says we no longer have access. */
  revoked?: { at: number; reason: 'removed' | 'archived' | 'deleted' };
  /** Last known permissions in that team (from the server), for greying out menu items offline. */
  perms?: { write: boolean; upload: boolean; export: boolean };
}

export class ProjectLocked extends Error {
  constructor(msg: string, readonly reason: 'readOnly' | 'revoked') { super(msg); }
}

export const DELETED_MSG = '这个团队项目已被管理员删除。可以等管理员从回收站恢复，或者右键选「重新上传到团队」「转为我的项目」后再修改';
export const REVOKED_MSG = '你已经不在这个团队里了（或项目被下架），这个项目已锁定：不能连接、不能导出。可以从本机移除它';
export const READONLY_MSG = '这是团队项目，你的权限是只读：可以连接使用，但不能修改。需要修改请找管理员开通「可编辑」';

export function linkOf(p: Project | undefined): TeamLink | undefined {
  return (p as { team?: TeamLink } | undefined)?.team;
}

/** Why this project can't be edited, or null if it can. */
export function editBlock(p: Project | undefined): ProjectLocked | null {
  const t = linkOf(p);
  if (!t) return null;
  if (t.revoked?.reason === 'deleted') return new ProjectLocked(DELETED_MSG, 'revoked');
  if (t.revoked) return new ProjectLocked(REVOKED_MSG, 'revoked');
  if (t.readOnly) return new ProjectLocked(READONLY_MSG, 'readOnly');
  return null;
}

/** Why connections in this project can't be opened, or null. Read-only projects can still be used. */
export function useBlock(p: Project | undefined): ProjectLocked | null {
  const t = linkOf(p);
  // A deleted project stays usable: connecting to its servers is still the user's work.
  return t?.revoked && t.revoked.reason !== 'deleted' ? new ProjectLocked(REVOKED_MSG, 'revoked') : null;
}

/** The project was deleted on the server: the user picks 重新上传 / 转为我的项目. */
export const isDeletedOnServer = (p: Project | undefined) => linkOf(p)?.revoked?.reason === 'deleted';

/**
 * 转为我的项目: drop the team link, keep everything local. Afterwards it's an ordinary personal
 * project (editable, exportable offline, can be uploaded again). Its stable sync keys stay, which
 * is harmless and keeps a later re-upload's item keys identical.
 */
export function detachProject(p: Project): void {
  delete (p as { team?: TeamLink }).team;
  p.owner = 'personal';
}

export const projectOfEnv = (d: AppData, envId: string | undefined) => {
  const env = d.envs.find((e) => e.id === envId);
  return env ? d.projects.find((p) => p.id === env.projectId) : undefined;
};
export const projectOfConn = (d: AppData, connId: string) => {
  const c = d.connections.find((x) => x.id === connId);
  return c ? projectOfEnv(d, c.envId) : undefined;
};

/**
 * Reconcile local team links with what the server reports. `visible` maps teamId to the set of
 * project ids I can see there plus my permissions; a team missing from the map means I'm not in it.
 * Returns how many projects changed state, so the caller only saves when needed.
 */
export function reconcile(
  d: AppData,
  visible: Map<string, { projects: Map<string, { write: boolean }>; perms: { write: boolean; upload: boolean; export: boolean }; name: string; deleted?: Set<string> }>,
  now = Date.now(),
): { revoked: string[]; deleted: string[]; restored: string[]; changed: number } {
  // revoked = newly locked (removed / taken down); deleted = newly found deleted on the server,
  // which is NOT a lock, so the UI words it differently.
  const out = { revoked: [] as string[], deleted: [] as string[], restored: [] as string[], changed: 0 };
  for (const p of d.projects) {
    const t = linkOf(p);
    if (!t) continue;
    const team = visible.get(t.teamId);
    const proj = team?.projects.get(t.teamProjectId);
    if (!team || !proj) {
      const reason = !team ? 'removed' : team.deleted?.has(t.teamProjectId) ? 'deleted' : 'archived';
      if (t.revoked?.reason !== reason) {
        // Report each project once per state it enters (deleted -> archived is news: now it's locked).
        (reason === 'deleted' ? out.deleted : out.revoked).push(p.name);
        t.revoked = { at: now, reason };
        out.changed++;
      }
      continue;
    }
    if (t.revoked) { delete t.revoked; out.restored.push(p.name); out.changed++; }
    const ro = !proj.write;
    if (!!t.readOnly !== ro) { t.readOnly = ro; out.changed++; }
    const perms = { ...team.perms, write: proj.write };
    if (JSON.stringify(t.perms) !== JSON.stringify(perms)) { t.perms = perms; out.changed++; }
    if (t.teamName !== team.name) { t.teamName = team.name; out.changed++; }
  }
  return out;
}
