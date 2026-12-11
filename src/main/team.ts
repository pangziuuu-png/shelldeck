import type { Store } from './store';
import type { Updater } from './updater';
import { applyItems, assignKeys, fingerprints, markDirty, plainSecrets, toItems, type Item } from './teamitems';
import { reconcile, useBlock, editBlock, detachProject, isDeletedOnServer } from './teamlock';

/**
 * Team client (main process), design/v28-team3.html.
 *
 * The desktop app only signs in and moves projects: list my teams, download, update, sync back,
 * upload (if allowed), and ask before exporting a team project. Creating teams, adding members and
 * setting permissions all happen in the admin web UI.
 *
 * Secrets travel as plaintext over the same pinned-certificate TLS connection the updater uses; the
 * server encrypts them with its master key. Locally they go into the master-password vault like any
 * other password. The only team secret kept here is the session token:
 *   passwords['account:token']
 *
 * Not signed in = offline mode: everything local keeps working, team projects keep their last known
 * state, and export/import of offline packs is the way to carry projects to a customer's machine.
 */
const TOKEN = 'account:token';
/** Remembered team login (JSON: username, password, auto), in the vault like every other password. */
const REMEMBER = 'account:remember';

export class TeamError extends Error { constructor(public code: string, msg: string) { super(msg); } }

export interface Account { username: string; displayName?: string; server: string }
export interface Perms { role: 'admin' | 'editor' | 'viewer'; download: boolean; write: boolean; upload: boolean; export: boolean; manage: boolean }

export class TeamClient {
  private account?: Account;
  constructor(private store: Store, private updater: Updater) {}

  private get server() { const s = this.updater.config().server; if (!s) throw new TeamError('no_server', '还没有配置服务器地址（设置 → 升级与服务器）'); return s; }
  private get token() { return this.store.getSecret('passwords', TOKEN); }

  private async req<T = any>(method: string, path: string, body?: unknown, auth = true): Promise<T> {
    try { return await this.req1<T>(method, path, body, auth); } catch (e: any) {
      // Expired or missing session + auto-login on: sign in again and retry once.
      if (auth && e?.code === 'not_logged_in' && (await this.relogin())) return this.req1<T>(method, path, body, auth);
      throw e;
    }
  }

  private async req1<T = any>(method: string, path: string, body?: unknown, auth = true): Promise<T> {
    const headers: Record<string, string> = {};
    if (auth) { const t = this.token; if (!t) throw new TeamError('not_logged_in', '请先登录团队账号'); headers.authorization = `Bearer ${t}`; }
    if (body !== undefined) headers['content-type'] = 'application/json';
    let r: Response;
    try {
      r = await this.updater.fetch(`${this.server}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch (e: any) {
      throw new TeamError('offline', `连不上服务器（${e?.message ?? e}）。不登录也能用全部本地功能`);
    }
    const text = await r.text();
    let data: any = null; try { data = text ? JSON.parse(text) : null; } catch { /* not json */ }
    if (r.status === 401 && auth) { this.store.setSecret('passwords', TOKEN, undefined); this.account = undefined; throw new TeamError('not_logged_in', '登录已过期，请重新登录'); }
    if (!r.ok) throw new TeamError(data?.error?.code ?? 'http', data?.error?.message ?? `服务器返回 ${r.status}`);
    return data as T;
  }

  // ---------------------------------------------------------------- account
  async status() {
    const server = this.updater.config().server;
    if (!this.token && !(server && (await this.relogin()))) return { loggedIn: false as const, server };
    try {
      const me = await this.req('GET', '/api/v1/auth/me');
      this.account = { username: me.username, displayName: me.displayName, server: this.server };
      return { loggedIn: true as const, ...this.account };
    } catch (e: any) {
      if (e.code === 'not_logged_in') return { loggedIn: false as const, server };
      // Signed in, but the server can't be reached right now: say so, keep the session.
      return { loggedIn: true as const, offline: true, error: e.message, username: this.account?.username ?? '', server };
    }
  }
  /**
   * Login. An empty password means "use the remembered one". `opts` updates what is remembered:
   * remember = keep username + password in the vault; auto = sign in again by itself when the
   * session expires (needs remember).
   */
  async login(username: string, password: string, opts?: { remember?: boolean; auto?: boolean }) {
    const saved = this.remembered();
    if (!password && saved?.username === username) password = saved.password;
    const r = await this.req('POST', '/api/v1/auth/login', { username, password }, false);
    this.store.setSecret('passwords', TOKEN, r.token);
    this.account = { username: r.user.username, displayName: r.user.displayName, server: this.server };
    if (opts) {
      if (opts.remember) this.store.setSecret('passwords', REMEMBER, JSON.stringify({ username, password, auto: !!opts.auto }));
      else this.store.setSecret('passwords', REMEMBER, undefined);
    }
    return this.account;
  }
  /** What the login form should prefill. The password itself never leaves the main process. */
  saved() {
    const s = this.remembered();
    return s ? { username: s.username, remember: true, auto: s.auto, hasPassword: !!s.password } : { username: '', remember: false, auto: false, hasPassword: false };
  }
  private remembered(): { username: string; password: string; auto: boolean } | undefined {
    if (!this.store.unlocked) return undefined;
    try { const v = this.store.getSecret('passwords', REMEMBER); return v ? JSON.parse(v) : undefined; } catch { return undefined; }
  }
  /** Session gone (expired / server restarted it): sign in again with the remembered password, once. */
  private async relogin(): Promise<boolean> {
    const s = this.remembered();
    if (!s?.auto || !s.password) return false;
    try { await this.login(s.username, s.password); return true; } catch { return false; }
  }
  /**
   * Sign out. Downloaded team projects stay on this machine with their last known permissions.
   * Signing out on purpose also turns auto-login off (otherwise it would sign straight back in);
   * the remembered username/password stay for the form.
   */
  async logout() {
    try { if (this.token) await this.req1('POST', '/api/v1/auth/logout'); } catch { /* offline: still forget locally */ }
    this.store.setSecret('passwords', TOKEN, undefined);
    this.account = undefined;
    const s = this.remembered();
    if (s?.auto) this.store.setSecret('passwords', REMEMBER, JSON.stringify({ ...s, auto: false }));
  }

  // ---------------------------------------------------------------- teams / projects I can see
  /**
   * My teams with the projects in each, and whether each is already on this machine. Also
   * reconciles local team projects: one I've lost access to gets locked; one I regained is unlocked;
   * read-only follows the current permission.
   */
  async overview() {
    const teams = await this.req<{ id: string; name: string; permissions: Perms }[]>('GET', '/api/v1/teams');
    const details = await Promise.all(teams.map((t) => this.req<{ id: string; name: string; permissions: Perms; projects: any[]; deleted?: string[] }>('GET', `/api/v1/teams/${t.id}`)));
    const d = this.store.data;
    const visible = new Map(details.map((t) => [t.id, {
      name: t.name,
      perms: { write: t.permissions.write, upload: t.permissions.upload, export: t.permissions.export },
      projects: new Map(t.projects.map((p) => [p.id, { write: !!p.permissions?.write }])),
      deleted: new Set(t.deleted ?? []),
    }]));
    const rec = reconcile(d, visible);
    if (rec.changed) this.store.save();
    return {
      teams: details.map((t) => ({
        id: t.id, name: t.name, permissions: t.permissions,
        projects: t.projects.map((p) => {
          const local = d.projects.find((x) => x.team?.teamProjectId === p.id);
          return {
            id: p.id, code: p.code, name: p.name, note: p.note, revision: p.revision, updatedAt: p.updatedAt, updatedBy: p.updatedBy,
            conns: p.conns, permissions: p.permissions,
            local: local ? { projectId: local.id, base: local.team!.base, behind: p.revision > local.team!.base } : null,
            codeTaken: !local && d.projects.some((x) => x.code === p.code) ? d.projects.find((x) => x.code === p.code)!.name : null,
          };
        }),
      })),
      revoked: rec.revoked,
      deleted: rec.deleted,
      restored: rec.restored,
    };
  }

  private secrets() { return { get: (k: any, id: string) => this.store.getSecret(k, id), set: (k: any, id: string, v: any) => this.store.setSecret(k, id, v) }; }

  /** Upload a local personal project to a team (needs the upload permission; the server enforces it). */
  async share(projectId: string, teamId: string) {
    const d = this.store.data;
    const p = d.projects.find((x) => x.id === projectId);
    if (!p) throw new TeamError('not_found', '项目不存在');
    // A copy whose team project was deleted may be uploaded again (to the same or another team) as a
    // brand-new team project; any other team project must sync instead.
    if (p.team && !isDeletedOnServer(p)) throw new TeamError('already', '这个项目已经是团队项目了，用「更新 / 同步」');
    if (!p.codeConfirmed) throw new TeamError('code_unconfirmed', '先在「项目信息」里确认项目编号，再上传到团队');
    assignKeys(d, projectId);
    const items = toItems(d, projectId, this.secrets());
    const r = await this.req('POST', `/api/v1/teams/${teamId}/projects`, { code: p.code, name: p.name, note: p.note ?? '', items });
    p.team = { teamId, teamProjectId: r.id, base: r.revision, synced: fingerprints(items, plainSecrets(d, projectId, this.secrets())), lastSyncAt: Date.now() };
    p.owner = 'shared';
    this.store.save();
    return { items: items.length, revision: r.revision };
  }

  /** Download a team project as a new local project. */
  async download(teamId: string, teamProjectId: string) {
    const full = await this.req('GET', `/api/v1/teams/${teamId}/projects/${teamProjectId}`);
    const d = this.store.data;
    const already = d.projects.find((x) => x.team?.teamProjectId === teamProjectId);
    if (already) throw new TeamError('already', `已经下载过了（本机项目「${already.name}」），用「更新」`);
    const clash = d.projects.find((x) => x.code === full.code);
    if (clash) throw new TeamError('code_taken', `本机已有编号 ${full.code} 的项目「${clash.name}」。请先把那个项目改名删除，或者让管理员确认是不是同一个项目`);
    const { randomUUID } = await import('node:crypto');
    const p = { id: randomUUID(), name: full.name, owner: 'shared' as const, code: full.code, codeConfirmed: true, note: full.note || undefined, createdAt: Date.now() };
    d.projects.push(p);
    const pulled = [...full.items, ...full.secrets.map((s: any) => ({ kind: 'secret', key: s.key, data: s.data }))];
    const counts = applyItems(d, p.id, pulled, this.secrets());
    const items = toItems(d, p.id, this.secrets());
    const perms = full.permissions as Perms;
    (p as any).team = {
      teamId, teamProjectId, base: full.revision, synced: fingerprints(items, plainSecrets(d, p.id, this.secrets())),
      readOnly: !full.canWrite, lastSyncAt: Date.now(),
      perms: { write: !!full.canWrite, upload: !!perms?.upload, export: !!perms?.export },
    };
    this.store.save();
    return { projectId: p.id, ...counts };
  }

  private localItems(projectId: string): Item[] {
    const d = this.store.data;
    const p = d.projects.find((x) => x.id === projectId)!;
    assignKeys(d, projectId);
    const plain = plainSecrets(d, projectId, this.secrets());
    return markDirty(toItems(d, projectId, this.secrets()), plain, p.team!);
  }

  /** Preview: what a sync would pull / push, and conflicts. Nothing changes locally or remotely. */
  async preview(projectId: string, resolutions?: Record<string, 'mine' | 'theirs'>) {
    const p = this.linked(projectId);
    const items = this.localItems(projectId);
    const r = await this.req('POST', `/api/v1/teams/${p.team!.teamId}/projects/${p.team!.teamProjectId}/sync`, { base: p.team!.base, items, resolutions });
    // Secret values never come back in a preview; label them for the dialog instead.
    return { ...r, conflicts: r.conflicts.map((c: any) => (c.kind === 'secret' ? { ...c, mine: c.mineDeleted ? null : '（已修改）', theirs: c.theirsDeleted ? null : '（已修改）' } : c)) };
  }

  /**
   * Commit picks, then apply what came down and record the new base. For a read-only member this is
   * the 「更新」 button: nothing is pushed, everything on the server is pulled.
   */
  async sync(projectId: string, resolutions: Record<string, 'mine' | 'theirs'> = {}, prodConfirmed = false) {
    const p = this.linked(projectId);
    const t = p.team!;
    // A read-only copy can't have local edits (they're blocked in the API), so send it as clean:
    // then the server never sees "edits" it would have to refuse.
    const items = t.readOnly ? this.localItems(projectId).map(({ dirty: _d, ...i }) => i) : this.localItems(projectId);
    const r = await this.req('POST', `/api/v1/teams/${t.teamId}/projects/${t.teamProjectId}/commit`, { base: t.base, items, resolutions, prodConfirmed });
    const counts = applyItems(this.store.data, projectId, r.pull, this.secrets());
    const after = toItems(this.store.data, projectId, this.secrets());
    const fp = fingerprints(after, plainSecrets(this.store.data, projectId, this.secrets()));
    const blocked = new Set((r.blocked ?? []).map((b: any) => `${b.kind}:${b.key}`));
    for (const k of blocked) delete fp[k as string];
    p.team = { ...t, base: r.revision, synced: { ...t.synced, ...fp }, lastSyncAt: Date.now() };
    for (const k of Object.keys(p.team.synced)) if (!(k in fp) && !blocked.has(k)) delete p.team.synced[k];
    this.store.save();
    return { revision: r.revision, pushed: r.pushed, pulled: counts, blocked: r.blocked?.length ?? 0 };
  }

  /**
   * 转为我的项目: keep the local copy as a personal project. Allowed for a copy whose team project
   * was deleted, and for any team project the user wants to stop syncing (it never changes the
   * server). Not allowed for a revoked (removed / taken down) copy: that would undo the admin's
   * decision to cut access.
   */
  detach(projectId: string) {
    const p = this.store.data.projects.find((x) => x.id === projectId);
    if (!p) throw new TeamError('not_found', '项目不存在');
    if (!p.team) throw new TeamError('not_team', '这个项目本来就是你自己的');
    if (p.team.revoked && p.team.revoked.reason !== 'deleted') throw new TeamError('revoked', '你已经没有这个团队项目的权限了，不能转为自己的项目。只能从本机移除');
    if (p.team.readOnly && !isDeletedOnServer(p)) throw new TeamError('readonly', '只读的团队项目不能转为自己的项目（那等于绕过只读权限）');
    detachProject(p);
    this.store.save();
    return { projectId: p.id, name: p.name };
  }

  /** Asked by Api.exportProject before writing an offline pack of a team project. */
  async exportCheck(teamId: string, teamProjectId: string, secrets: number) {
    if (!this.token) throw new TeamError('not_logged_in', '导出团队项目需要先登录团队账号（自己的项目不受影响）');
    await this.req('POST', `/api/v1/teams/${teamId}/projects/${teamProjectId}/export`, { secrets });
  }

  /** What the UI should allow for a local project, computed in one place. */
  localState(projectId: string) {
    const p = this.store.data.projects.find((x) => x.id === projectId);
    if (!p?.team) return { team: false as const };
    return {
      team: true as const,
      teamName: p.team.teamName,
      revoked: !!p.team.revoked,
      readOnly: !!editBlock(p),
      canUse: !useBlock(p),
      canExport: !p.team.revoked && !!p.team.perms?.export,
      canSync: !p.team.revoked,
      deleted: isDeletedOnServer(p),
      lastSyncAt: p.team.lastSyncAt,
    };
  }

  private linked(projectId: string) {
    const p = this.store.data.projects.find((x) => x.id === projectId);
    if (!p) throw new TeamError('not_found', '项目不存在');
    if (!p.team) throw new TeamError('not_team', '这个项目不是团队项目');
    if (p.team.revoked) throw new TeamError('revoked', '你已经没有这个团队项目的权限了。可以从本机移除它');
    return p;
  }
}
