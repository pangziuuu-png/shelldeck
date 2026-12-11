/** Typed wrapper over window.sd.team (main/team.ts). Every call resolves to the value or throws. */
export class TeamCallError extends Error { constructor(public code: string, msg: string) { super(msg); } }

type Raw = { ok: boolean; value?: any; error?: string; code?: string };
const t = () => (window as any).sd.team as Record<string, (...a: unknown[]) => Promise<Raw>>;
async function call<T = any>(m: string, ...a: unknown[]): Promise<T> {
  const r = await t()[m](...a);
  if (!r.ok) throw new TeamCallError(r.code ?? 'error', r.error ?? '操作失败');
  return r.value as T;
}

export type Role = 'admin' | 'editor' | 'viewer';
export interface Perms { role: Role; download: boolean; write: boolean; upload: boolean; export: boolean; manage: boolean }
export interface TeamProject {
  id: string; code: string; name: string; note: string; revision: number; updatedAt: string; updatedBy: string | null; conns: number;
  permissions: Perms;
  local: { projectId: string; base: number; behind: boolean } | null;
  /** Name of a local project that already uses this code (so download would clash). */
  codeTaken: string | null;
}
export interface Overview { teams: { id: string; name: string; permissions: Perms; projects: TeamProject[] }[]; revoked: string[]; deleted: string[]; restored: string[] }
export interface LocalState {
  team: boolean; teamName?: string; revoked?: boolean; readOnly?: boolean; canUse?: boolean; canExport?: boolean; canSync?: boolean; lastSyncAt?: number; deleted?: boolean;
}
export interface SyncPreview {
  revision: number; canWrite: boolean;
  pull: { kind: string; key: string; data?: any; deleted?: boolean; updatedBy?: string; updatedAt?: string }[];
  push: { kind: string; key: string; data?: any; deleted?: boolean }[];
  blocked: { kind: string; key: string; data?: any; deleted?: boolean }[];
  conflicts: { kind: string; key: string; mine: any; theirs: any; mineDeleted: boolean; theirsDeleted: boolean; theirsBy?: string; theirsAt?: string }[];
  summary: { pull: Counts; push: Counts; conflicts: number; blocked: number };
}
interface Counts { added: number; updated: number; removed: number; secrets: number }

export const team = {
  status: () => call<{ loggedIn: boolean; username?: string; displayName?: string; server: string; offline?: boolean; error?: string }>('status'),
  login: (u: string, p: string, o?: { remember: boolean; auto: boolean }) => call<{ username: string; displayName?: string }>('login', u, p, o),
  saved: () => call<{ username: string; remember: boolean; auto: boolean; hasPassword: boolean }>('saved'),
  logout: () => call('logout'),
  overview: () => call<Overview>('overview'),
  localState: (pid: string) => call<LocalState>('localState', pid),
  share: (pid: string, tid: string) => call<{ items: number; revision: number }>('share', pid, tid),
  download: (tid: string, tpid: string) => call<{ projectId: string; added: number; secrets: number }>('download', tid, tpid),
  preview: (pid: string, res?: Record<string, 'mine' | 'theirs'>) => call<SyncPreview>('preview', pid, res),
  sync: (pid: string, res: Record<string, 'mine' | 'theirs'>, prod: boolean) => call<{ revision: number; pushed: number; pulled: Counts; blocked: number }>('sync', pid, res, prod),
  /** 转为我的项目: keep the local copy, drop the team link. */
  detach: (pid: string) => call<{ projectId: string; name: string }>('detach', pid),
};

export const ROLE_LABEL: Record<Role, string> = { admin: '团队管理员', editor: '可编辑', viewer: '只读' };
