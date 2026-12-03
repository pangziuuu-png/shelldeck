import crypto from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Db } from './db.js';
import { audit, type Principal } from './auth.js';
import { SecretBox, SecretCorrupt, SecretKeyMissing } from './secretbox.js';
import {
  canExportProject, canManageTeam, canShareProject, canWriteProject, normalizeMembership, permissions, plan, summarize,
  ROLES, type ClientItem, type ItemKind, type Membership, type Role, type ServerItem,
} from './teamsync.js';

/**
 * Teams (design/v28-team3.html).
 *
 * Management lives in the admin web UI; the desktop client only signs in and downloads / syncs.
 * Secrets are encrypted here with the server's master key (secretbox.ts); the client sends and
 * receives plaintext over TLS and keeps it in its own local vault.
 *
 * Client routes (any signed-in account, scoped to their memberships):
 *   GET    /api/v1/teams                              my teams + my permissions in each
 *   GET    /api/v1/teams/:id                          projects I can see
 *   POST   /api/v1/teams/:id/projects                 upload a project (needs upload permission)
 *   GET    /api/v1/teams/:id/projects/:pid            full project for a first download
 *   POST   /api/v1/teams/:id/projects/:pid/sync       plan only
 *   POST   /api/v1/teams/:id/projects/:pid/commit     apply
 *   POST   /api/v1/teams/:id/projects/:pid/export     ask permission to export an offline pack (logged)
 *
 * Admin routes (system admin, or a team admin for their own team):
 *   GET    /api/v1/admin/teams                        all teams (system admin) / teams I administer
 *   POST   /api/v1/admin/teams                        create (system admin)
 *   PATCH  /api/v1/admin/teams/:id                    rename / archive
 *   DELETE /api/v1/admin/teams/:id                    delete (system admin; must type the name)
 *   GET    /api/v1/admin/teams/:id                    members, projects
 *   POST   /api/v1/admin/teams/:id/members            add an account
 *   PATCH  /api/v1/admin/teams/:id/members/:uid       role / flags
 *   DELETE /api/v1/admin/teams/:id/members/:uid       remove
 *   PATCH  /api/v1/admin/teams/:id/projects/:pid      archive (下架) / restore
 *   DELETE /api/v1/admin/teams/:id/projects/:pid      delete (must type the code)
 *   GET    /api/v1/admin/teams/:id/log                team log + secret access
 *   GET    /api/v1/admin/accounts                     accounts a team admin may add (id, name only)
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const KINDS: ItemKind[] = ['meta', 'env', 'conn', 'console', 'cert', 'secret'];
const CODE_RE = /^[A-Z0-9][A-Z0-9._-]{1,39}$/;
const MAX_ITEMS = 5000;
const MAX_BLOB = 256 * 1024;

export class TeamError extends Error { constructor(public status: number, public code: string, msg: string) { super(msg); } }
const bad = (m: string, c = 'bad_request') => new TeamError(400, c, m);
const notFound = (m = '不存在') => new TeamError(404, 'not_found', m);
const forbidden = (m = '没有权限') => new TeamError(403, 'forbidden', m);

export interface Deps { db: Db; requireUser: (req: FastifyRequest) => Principal; box: SecretBox }

interface MemberRow { role: Role; can_upload: boolean; can_export: boolean; name: string; archived: boolean }
const asMembership = (r: MemberRow): Membership => ({ role: r.role, canUpload: r.can_upload, canExport: r.can_export });

export function registerTeams(app: FastifyInstance, { db, requireUser, box }: Deps) {
  const me = (req: FastifyRequest) => {
    const p = requireUser(req);
    if (p.kind !== 'user') throw forbidden('发布令牌不能访问团队，请用账号登录');
    return p;
  };
  const isSysAdmin = (p: Principal) => p.role === 'admin';

  /** My membership in a team, or 403. Archived teams are invisible to clients. */
  const member = async (req: FastifyRequest, teamId: string) => {
    if (!UUID.test(teamId)) throw notFound('团队不存在');
    const p = me(req);
    const r = (await db.query<MemberRow>(
      `SELECT m.role, m.can_upload, m.can_export, t.name, t.archived FROM team_members m JOIN teams t ON t.id = m.team_id
        WHERE m.team_id = $1 AND m.user_id = $2`, [teamId, p.id])).rows[0];
    if (!r || r.archived) throw forbidden('你不在这个团队里，或者团队已停用');
    return { ...p, ms: asMembership(r), teamName: r.name };
  };
  const logTeam = (teamId: string, projectId: string | null, actor: { id: string; name: string }, action: string, detail: object, ip: string) =>
    db.query('INSERT INTO team_log(team_id, project_id, actor_id, actor_name, action, detail, ip) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [teamId, projectId, actor.id, actor.name, action, JSON.stringify(detail), ip]);
  const logSecrets = (teamId: string, projectId: string, actor: { id: string; name: string }, action: 'download' | 'sync' | 'export', n: number, ip: string) =>
    db.query('INSERT INTO secret_access(team_id, project_id, user_id, user_name, action, secrets, ip) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [teamId, projectId, actor.id, actor.name, action, n, ip]);

  /** Server errors about the master key become a clear 503 rather than a generic 500. */
  const sealed = <T>(f: () => T): T => {
    try { return f(); } catch (e) {
      if (e instanceof SecretKeyMissing) throw new TeamError(503, 'no_secret_key', e.message);
      if (e instanceof SecretCorrupt) throw new TeamError(500, 'secret_corrupt', e.message);
      throw e;
    }
  };

  // ================================================================ client routes
  app.get('/api/v1/teams', async (req) => {
    const p = me(req);
    const rows = (await db.query<MemberRow & { id: string; createdAt: Date; projects: number }>(
      `SELECT t.id, t.name, m.role, m.can_upload, m.can_export, t.created_at AS "createdAt",
              (SELECT count(*)::int FROM team_projects x WHERE x.team_id = t.id AND NOT x.archived AND x.deleted_at IS NULL) AS projects
         FROM team_members m JOIN teams t ON t.id = m.team_id
        WHERE m.user_id = $1 AND NOT t.archived ORDER BY t.created_at`, [p.id])).rows;
    return rows.map((r) => ({ id: r.id, name: r.name, createdAt: r.createdAt, projects: r.projects, permissions: permissions(asMembership(r)) }));
  });

  app.get<{ Params: { id: string } }>('/api/v1/teams/:id', async (req) => {
    const m = await member(req, req.params.id);
    const projects = (await db.query(
      `SELECT p.id, p.code, p.name, p.note, p.revision, p.updated_at AS "updatedAt", u.username AS "updatedBy",
              (SELECT count(*)::int FROM project_items i WHERE i.project_id = p.id AND i.kind = 'conn' AND NOT i.deleted) AS conns,
              (SELECT g.access FROM project_grants g WHERE g.project_id = p.id AND g.user_id = $2) AS access
         FROM team_projects p LEFT JOIN users u ON u.id = p.updated_by
        WHERE p.team_id = $1 AND NOT p.archived AND p.deleted_at IS NULL ORDER BY p.name`, [req.params.id, m.id])).rows
      .map((r: any) => ({ ...r, revision: Number(r.revision), access: undefined, permissions: permissions(m.ms, r.access ?? undefined) }));
    const deleted = (await db.query<{ id: string }>('SELECT id FROM team_projects WHERE team_id = $1 AND deleted_at IS NOT NULL', [req.params.id])).rows.map((r) => r.id);
    return { id: req.params.id, name: m.teamName, permissions: permissions(m.ms), projects, deleted };
  });

  const project = async (req: FastifyRequest, teamId: string, pid: string) => {
    const m = await member(req, teamId);
    if (!UUID.test(pid)) throw notFound('项目不存在');
    const p = (await db.query(
      `SELECT p.*, (SELECT g.access FROM project_grants g WHERE g.project_id = p.id AND g.user_id = $3) AS access
         FROM team_projects p WHERE p.id = $1 AND p.team_id = $2`, [pid, teamId, m.id])).rows[0];
    if (!p || p.archived || p.deleted_at) throw notFound('项目不存在、已下架或已删除');
    return { m, p, canWrite: canWriteProject(m.ms.role, p.access ?? undefined) };
  };

  app.post<{ Params: { id: string }; Body: { code: string; name: string; note?: string; items: ClientItem[] } }>('/api/v1/teams/:id/projects', {
    bodyLimit: 16 * 1024 * 1024,
    schema: { body: { type: 'object', required: ['code', 'name', 'items'], properties: {
      code: { type: 'string', maxLength: 40 }, name: { type: 'string', minLength: 1, maxLength: 80 }, note: { type: 'string', maxLength: 500 },
      items: { type: 'array', maxItems: MAX_ITEMS } } } },
  }, async (req) => {
    const m = await member(req, req.params.id);
    if (!canShareProject(m.ms)) throw forbidden('你没有「上传新项目」权限，请找管理员在后台开通');
    const code = req.body.code.trim().toUpperCase();
    if (!CODE_RE.test(code)) throw bad('项目编号格式不对');
    const items = validateItems(req.body.items);
    const exists = (await db.query('SELECT id, name, archived FROM team_projects WHERE team_id = $1 AND upper(code) = $2 AND deleted_at IS NULL', [req.params.id, code])).rows[0];
    if (exists) throw new TeamError(409, 'exists', exists.archived
      ? `团队里有一个已下架的项目用了编号 ${code}（「${exists.name}」），请让管理员重新上架或删除它`
      : `团队里已经有编号 ${code} 的项目「${exists.name}」，请改用同步而不是重新上传`);
    const pid = crypto.randomUUID();
    const secrets = items.filter((i) => i.kind === 'secret' && !i.deleted).length;
    await db.tx(async (t) => {
      await t.query('INSERT INTO team_projects(id, team_id, code, name, note, revision, updated_by) VALUES ($1,$2,$3,$4,$5,1,$6)',
        [pid, req.params.id, code, req.body.name.trim(), req.body.note ?? '', m.id]);
      for (const it of items) await writeItem(t, pid, it, 1, m.id);
    });
    await logTeam(req.params.id, pid, m, 'project.share', { code, name: req.body.name.trim(), items: items.length, secrets }, req.ip);
    await touchSync(req.params.id, m.id);
    return { id: pid, code, revision: 1, items: items.length };
  });

  /** Everything needed for a first download (and the base for later syncs). Secrets are decrypted here. */
  app.get<{ Params: { id: string; pid: string } }>('/api/v1/teams/:id/projects/:pid', async (req) => {
    const { m, p, canWrite } = await project(req, req.params.id, req.params.pid);
    const items = (await db.query<ServerItem>(
      `SELECT i.kind, i.key, i.data, i.revision, i.deleted, u.username AS "updatedBy", i.updated_at AS "updatedAt"
         FROM project_items i LEFT JOIN users u ON u.id = i.updated_by WHERE i.project_id = $1 AND NOT i.deleted`, [req.params.pid])).rows
      .map((i) => ({ ...i, revision: Number(i.revision) }));
    const raw = (await db.query<{ key: string; ciphertext: string; revision: string }>(
      'SELECT key, ciphertext, revision FROM team_secrets WHERE project_id = $1 AND NOT deleted', [req.params.pid])).rows;
    const secrets = sealed(() => raw.map((s) => ({ key: s.key, data: box.decrypt(s.key, s.ciphertext), revision: Number(s.revision) })));
    await logSecrets(req.params.id, req.params.pid, m, 'download', secrets.length, req.ip);
    await touchSync(req.params.id, m.id);
    return { id: p.id, code: p.code, name: p.name, note: p.note, revision: Number(p.revision), permissions: permissions(m.ms, p.access ?? undefined), canWrite, items, secrets };
  });

  /** What a sync would do. Nothing is written; secret values in the plan are plaintext for the client. */
  app.post<{ Params: { id: string; pid: string }; Body: { base: number; items: ClientItem[]; resolutions?: Record<string, 'mine' | 'theirs'> } }>('/api/v1/teams/:id/projects/:pid/sync', {
    bodyLimit: 16 * 1024 * 1024,
    schema: { body: { type: 'object', required: ['base', 'items'], properties: { base: { type: 'integer', minimum: 0 }, items: { type: 'array', maxItems: MAX_ITEMS }, resolutions: { type: 'object' } } } },
  }, async (req) => {
    const { p, canWrite } = await project(req, req.params.id, req.params.pid);
    const client = validateItems(req.body.items, true);
    const server = await serverItems(req.params.pid);
    const pl = plan({ base: Number(req.body.base), serverRevision: Number(p.revision), server, client, resolutions: req.body.resolutions, readOnly: !canWrite });
    // The preview only needs to know a secret changed, not its value: blank them out.
    const hide = <T extends { kind: ItemKind; data?: unknown }>(c: T) => (c.kind === 'secret' ? { ...c, data: undefined } : c);
    return {
      revision: Number(p.revision), canWrite,
      pull: pl.pull.map(hide), push: pl.push.map(hide), blocked: pl.blocked.map(hide),
      conflicts: pl.conflicts.map((c) => (c.kind === 'secret' ? { ...c, mine: undefined, theirs: undefined } : c)),
      upToDate: pl.upToDate, summary: summarize(pl),
    };
  });

  app.post<{ Params: { id: string; pid: string }; Body: { base: number; items: ClientItem[]; resolutions?: Record<string, 'mine' | 'theirs'>; prodConfirmed?: boolean } }>('/api/v1/teams/:id/projects/:pid/commit', {
    bodyLimit: 16 * 1024 * 1024,
    schema: { body: { type: 'object', required: ['base', 'items'], properties: { base: { type: 'integer', minimum: 0 }, items: { type: 'array', maxItems: MAX_ITEMS }, resolutions: { type: 'object' }, prodConfirmed: { type: 'boolean' } } } },
  }, async (req) => {
    const { m, p, canWrite } = await project(req, req.params.id, req.params.pid);
    const client = validateItems(req.body.items, true);
    const server = await serverItems(req.params.pid);
    const pl = plan({ base: Number(req.body.base), serverRevision: Number(p.revision), server, client, resolutions: req.body.resolutions, readOnly: !canWrite });
    if (pl.conflicts.length) throw new TeamError(409, 'conflicts', '有冲突还没处理，请先选择每一项用谁的');
    if (!canWrite && (pl.push.length || pl.blocked.length)) throw forbidden('你对这个项目只有只读权限，本地改动不会上传');
    const prod = pl.push.filter((c) => c.kind === 'conn' && isProd(c.data));
    if (prod.length && !req.body.prodConfirmed) throw new TeamError(409, 'prod_confirm', `有 ${prod.length} 处生产环境的改动，请确认后再提交`);
    const rev = Number(p.revision) + 1;
    if (pl.push.length) {
      await db.tx(async (t) => {
        const cur = (await t.query<{ revision: string }>('SELECT revision FROM team_projects WHERE id = $1 FOR UPDATE', [req.params.pid])).rows[0];
        if (Number(cur.revision) !== Number(p.revision)) throw new TeamError(409, 'stale', '别人刚提交了改动，请重新同步一次');
        for (const c of pl.push) await writeItem(t, req.params.pid, { kind: c.kind, key: c.key, data: c.data, deleted: c.deleted } as ClientItem, rev, m.id);
        await t.query('UPDATE team_projects SET revision = $2, updated_by = $3, updated_at = now() WHERE id = $1', [req.params.pid, rev, m.id]);
      });
      await logTeam(req.params.id, req.params.pid, m, 'project.sync', {
        pushed: pl.push.length, revision: rev,
        items: pl.push.slice(0, 20).map((c) => ({ kind: c.kind, key: c.key, deleted: !!c.deleted })),
        prod: prod.length,
      }, req.ip);
    }
    // Secrets the client is about to receive: decrypt them, and record that they left the server.
    const pull = sealed(() => pl.pull.map((c) => (c.kind === 'secret' && !c.deleted && typeof c.data === 'string' ? { ...c, data: box.decrypt(c.key, c.data) } : c)));
    const pulledSecrets = pull.filter((c) => c.kind === 'secret' && !c.deleted).length;
    if (pulledSecrets) await logSecrets(req.params.id, req.params.pid, m, 'sync', pulledSecrets, req.ip);
    await touchSync(req.params.id, m.id);
    return { revision: pl.push.length ? rev : Number(p.revision), pushed: pl.push.length, pull, blocked: pl.blocked, prod: prod.length };
  });

  /**
   * The client asks before writing an offline pack of a team project. The pack itself is built on the
   * client from its local copy; this call is the permission check and the audit trail.
   */
  app.post<{ Params: { id: string; pid: string }; Body: { secrets?: number } }>('/api/v1/teams/:id/projects/:pid/export', {
    schema: { body: { type: ['object', 'null'], properties: { secrets: { type: 'integer', minimum: 0, maximum: 100000 } } } },
  }, async (req) => {
    const { m, p } = await project(req, req.params.id, req.params.pid);
    if (!canExportProject(m.ms)) throw forbidden('你没有「导出离线包」权限，请找管理员在后台开通');
    const n = Number(req.body?.secrets ?? 0);
    await logSecrets(req.params.id, req.params.pid, m, 'export', n, req.ip);
    await logTeam(req.params.id, req.params.pid, m, 'project.export', { code: p.code, secrets: n }, req.ip);
    return { ok: true };
  });

  // ================================================================ admin routes
  /** System admins see everything; team admins only their own teams. Everyone else: 403. */
  const adminOf = async (req: FastifyRequest, teamId: string) => {
    const p = me(req);
    if (!UUID.test(teamId)) throw notFound('团队不存在');
    const t = (await db.query<{ id: string; name: string; archived: boolean }>('SELECT id, name, archived FROM teams WHERE id = $1', [teamId])).rows[0];
    if (!t) throw notFound('团队不存在');
    if (isSysAdmin(p)) return { p, t, sys: true };
    const r = (await db.query<{ role: Role }>('SELECT role FROM team_members WHERE team_id = $1 AND user_id = $2', [teamId, p.id])).rows[0];
    if (!r || !canManageTeam(r.role)) throw forbidden('只有系统管理员或这个团队的管理员能管理它');
    return { p, t, sys: false };
  };
  const sysOnly = (req: FastifyRequest) => {
    const p = me(req);
    if (!isSysAdmin(p)) throw forbidden('只有系统管理员能做这个操作');
    return p;
  };

  app.get('/api/v1/admin/teams', async (req) => {
    const p = me(req);
    const where = isSysAdmin(p) ? '' : `WHERE t.id IN (SELECT team_id FROM team_members WHERE user_id = $1 AND role = 'admin')`;
    const rows = (await db.query(
      `SELECT t.id, t.name, t.archived, t.created_at AS "createdAt",
              (SELECT count(*)::int FROM team_members x WHERE x.team_id = t.id) AS members,
              (SELECT count(*)::int FROM team_projects x WHERE x.team_id = t.id AND NOT x.archived AND x.deleted_at IS NULL) AS projects,
              (SELECT string_agg(coalesce(nullif(u.display_name, ''), u.username), '、' ORDER BY u.username)
                 FROM team_members x JOIN users u ON u.id = x.user_id WHERE x.team_id = t.id AND x.role = 'admin') AS admins
         FROM teams t ${where} ORDER BY t.archived, t.created_at`, isSysAdmin(p) ? [] : [p.id])).rows;
    if (!isSysAdmin(p) && !rows.length) throw forbidden('你不是任何团队的管理员');
    return { teams: rows, canCreate: isSysAdmin(p) };
  });

  app.post<{ Body: { name: string } }>('/api/v1/admin/teams', {
    schema: { body: { type: 'object', required: ['name'], properties: { name: { type: 'string', minLength: 1, maxLength: 64 } } } },
  }, async (req) => {
    const p = sysOnly(req);
    const name = req.body.name.trim();
    if (!name) throw bad('请填写团队名称');
    const dup = (await db.query('SELECT 1 FROM teams WHERE lower(name) = lower($1)', [name])).rows.length;
    if (dup) throw new TeamError(409, 'exists', `已经有叫「${name}」的团队了`);
    const id = crypto.randomUUID();
    await db.query('INSERT INTO teams(id, name, created_by) VALUES ($1,$2,$3)', [id, name, p.id]);
    await logTeam(id, null, p, 'team.create', { name }, req.ip);
    await audit(db, p, 'team.create', name, {}, req.ip);
    return { id, name };
  });

  app.patch<{ Params: { id: string }; Body: { name?: string; archived?: boolean } }>('/api/v1/admin/teams/:id', {
    schema: { body: { type: 'object', properties: { name: { type: 'string', minLength: 1, maxLength: 64 }, archived: { type: 'boolean' } } } },
  }, async (req) => {
    const { p, t, sys } = await adminOf(req, req.params.id);
    const b = req.body;
    if (b.archived !== undefined && !sys) throw forbidden('只有系统管理员能停用团队');
    if (b.name !== undefined) {
      const name = b.name.trim();
      const dup = (await db.query('SELECT 1 FROM teams WHERE lower(name) = lower($1) AND id <> $2', [name, t.id])).rows.length;
      if (dup) throw new TeamError(409, 'exists', `已经有叫「${name}」的团队了`);
      await db.query('UPDATE teams SET name = $2 WHERE id = $1', [t.id, name]);
      await logTeam(t.id, null, p, 'team.rename', { from: t.name, to: name }, req.ip);
    }
    if (b.archived !== undefined) {
      await db.query('UPDATE teams SET archived = $2 WHERE id = $1', [t.id, b.archived]);
      await logTeam(t.id, null, p, b.archived ? 'team.archive' : 'team.restore', {}, req.ip);
      await audit(db, p, b.archived ? 'team.archive' : 'team.restore', t.name, {}, req.ip);
    }
    return { ok: true };
  });

  app.delete<{ Params: { id: string }; Body: { confirm: string } }>('/api/v1/admin/teams/:id', {
    schema: { body: { type: 'object', required: ['confirm'], properties: { confirm: { type: 'string', maxLength: 64 } } } },
  }, async (req) => {
    sysOnly(req);
    const { p, t } = await adminOf(req, req.params.id);
    if (req.body.confirm.trim() !== t.name) throw bad('确认的名称不对，团队没有删除', 'confirm_mismatch');
    await db.query('DELETE FROM teams WHERE id = $1', [t.id]);
    await audit(db, p, 'team.delete', t.name, {}, req.ip);
    return { ok: true };
  });

  app.get<{ Params: { id: string } }>('/api/v1/admin/teams/:id', async (req) => {
    const { t, sys } = await adminOf(req, req.params.id);
    const members = (await db.query(
      `SELECT u.id, u.username, u.display_name AS "displayName", u.disabled, m.role, m.can_upload AS "canUpload", m.can_export AS "canExport",
              m.joined_at AS "joinedAt", m.last_sync_at AS "lastSync"
         FROM team_members m JOIN users u ON u.id = m.user_id WHERE m.team_id = $1
        ORDER BY CASE m.role WHEN 'admin' THEN 0 WHEN 'editor' THEN 1 ELSE 2 END, u.username`, [t.id])).rows;
    const projects = (await db.query(
      `SELECT p.id, p.code, p.name, p.note, p.revision, p.archived, p.updated_at AS "updatedAt", uu.username AS "updatedBy",
              p.deleted_at AS "deletedAt", (SELECT username FROM users WHERE id = p.deleted_by) AS "deletedBy",
              (SELECT min(l.at) FROM team_log l WHERE l.project_id = p.id AND l.action = 'project.share') AS "sharedAt",
              (SELECT l.actor_name FROM team_log l WHERE l.project_id = p.id AND l.action = 'project.share' ORDER BY l.id LIMIT 1) AS "sharedBy",
              (SELECT count(*)::int FROM project_items i WHERE i.project_id = p.id AND i.kind = 'conn' AND NOT i.deleted) AS conns,
              (SELECT count(*)::int FROM team_secrets s WHERE s.project_id = p.id AND NOT s.deleted) AS secrets
         FROM team_projects p LEFT JOIN users uu ON uu.id = p.updated_by
        WHERE p.team_id = $1 ORDER BY p.deleted_at NULLS FIRST, p.archived, p.name`, [t.id])).rows.map((r: any) => ({ ...r, revision: Number(r.revision) }));
    return { id: t.id, name: t.name, archived: t.archived, members, projects, sysAdmin: sys, secretKey: box.configured };
  });

  /** Accounts a team admin may add. System admins already have the full user list. */
  app.get('/api/v1/admin/accounts', async (req) => {
    const p = me(req);
    if (!isSysAdmin(p)) {
      const n = (await db.query(`SELECT 1 FROM team_members WHERE user_id = $1 AND role = 'admin'`, [p.id])).rows.length;
      if (!n) throw forbidden();
    }
    return (await db.query(`SELECT id, username, display_name AS "displayName" FROM users WHERE NOT disabled ORDER BY username`)).rows;
  });

  const memberBody = { type: 'object', properties: {
    role: { type: 'string', enum: ROLES }, canUpload: { type: 'boolean' }, canExport: { type: 'boolean' } } } as const;

  app.post<{ Params: { id: string }; Body: { userId: string; role: Role; canUpload?: boolean; canExport?: boolean } }>('/api/v1/admin/teams/:id/members', {
    schema: { body: { ...memberBody, required: ['userId', 'role'], properties: { ...memberBody.properties, userId: { type: 'string', maxLength: 64 } } } },
  }, async (req) => {
    const { p, t } = await adminOf(req, req.params.id);
    if (!UUID.test(req.body.userId)) throw notFound('账号不存在');
    const u = (await db.query<{ username: string; disabled: boolean }>('SELECT username, disabled FROM users WHERE id = $1', [req.body.userId])).rows[0];
    if (!u) throw notFound('账号不存在');
    if (u.disabled) throw bad('这个账号已停用');
    const already = (await db.query('SELECT 1 FROM team_members WHERE team_id = $1 AND user_id = $2', [t.id, req.body.userId])).rows.length;
    if (already) throw new TeamError(409, 'exists', `${u.username} 已经在这个团队里了`);
    const ms = normalizeMembership({ role: req.body.role, canUpload: !!req.body.canUpload, canExport: !!req.body.canExport });
    await db.query('INSERT INTO team_members(team_id, user_id, role, can_upload, can_export, added_by) VALUES ($1,$2,$3,$4,$5,$6)',
      [t.id, req.body.userId, ms.role, ms.canUpload, ms.canExport, p.id]);
    await logTeam(t.id, null, p, 'member.add', { user: u.username, ...ms }, req.ip);
    return { ok: true, ...ms };
  });

  app.patch<{ Params: { id: string; uid: string }; Body: { role?: Role; canUpload?: boolean; canExport?: boolean } }>('/api/v1/admin/teams/:id/members/:uid', {
    schema: { body: memberBody },
  }, async (req) => {
    const { p, t } = await adminOf(req, req.params.id);
    if (!UUID.test(req.params.uid)) throw notFound('成员不存在');
    const cur = (await db.query<{ role: Role; can_upload: boolean; can_export: boolean; username: string }>(
      `SELECT m.role, m.can_upload, m.can_export, u.username FROM team_members m JOIN users u ON u.id = m.user_id WHERE m.team_id = $1 AND m.user_id = $2`,
      [t.id, req.params.uid])).rows[0];
    if (!cur) throw notFound('成员不存在');
    const next = normalizeMembership({
      role: req.body.role ?? cur.role,
      canUpload: req.body.canUpload ?? cur.can_upload,
      canExport: req.body.canExport ?? cur.can_export,
    });
    if (cur.role === 'admin' && next.role !== 'admin') await keepOneAdmin(t.id, req.params.uid);
    await db.query('UPDATE team_members SET role = $3, can_upload = $4, can_export = $5 WHERE team_id = $1 AND user_id = $2',
      [t.id, req.params.uid, next.role, next.canUpload, next.canExport]);
    await logTeam(t.id, null, p, 'member.update', { user: cur.username, from: { role: cur.role, canUpload: cur.can_upload, canExport: cur.can_export }, to: next }, req.ip);
    return { ok: true, ...next };
  });

  app.delete<{ Params: { id: string; uid: string } }>('/api/v1/admin/teams/:id/members/:uid', async (req) => {
    const { p, t } = await adminOf(req, req.params.id);
    if (!UUID.test(req.params.uid)) throw notFound('成员不存在');
    const cur = (await db.query<{ role: Role; username: string }>(
      'SELECT m.role, u.username FROM team_members m JOIN users u ON u.id = m.user_id WHERE m.team_id = $1 AND m.user_id = $2', [t.id, req.params.uid])).rows[0];
    if (!cur) throw notFound('成员不存在');
    if (cur.role === 'admin') await keepOneAdmin(t.id, req.params.uid);
    await db.query('DELETE FROM team_members WHERE team_id = $1 AND user_id = $2', [t.id, req.params.uid]);
    await logTeam(t.id, null, p, 'member.remove', { user: cur.username }, req.ip);
    // What has already been downloaded stays on that machine until it next signs in (then it locks).
    const took = (await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM secret_access WHERE team_id = $1 AND user_id = $2 AND secrets > 0`, [t.id, req.params.uid])).rows[0].n;
    return { ok: true, hadSecrets: took > 0 };
  });

  /** A system admin can always manage a team, but a team that has admins should not lose its last one by accident. */
  async function keepOneAdmin(teamId: string, leavingUser: string) {
    const n = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM team_members WHERE team_id = $1 AND role = 'admin' AND user_id <> $2`, [teamId, leavingUser])).rows[0].n;
    if (n === 0) throw new TeamError(409, 'last_admin', '这是团队里最后一个管理员。请先把另一个人设为团队管理员');
  }

  app.patch<{ Params: { id: string; pid: string }; Body: { archived: boolean } }>('/api/v1/admin/teams/:id/projects/:pid', {
    schema: { body: { type: 'object', required: ['archived'], properties: { archived: { type: 'boolean' } } } },
  }, async (req) => {
    const { p, t } = await adminOf(req, req.params.id);
    if (!UUID.test(req.params.pid)) throw notFound('项目不存在');
    const r = await db.query<{ code: string; name: string }>('UPDATE team_projects SET archived = $3 WHERE id = $1 AND team_id = $2 AND deleted_at IS NULL RETURNING code, name', [req.params.pid, t.id, req.body.archived]);
    const pr = r.rows[0];
    if (!pr) throw notFound('项目不存在');
    await logTeam(t.id, req.params.pid, p, req.body.archived ? 'project.archive' : 'project.restore', { code: pr.code, name: pr.name }, req.ip);
    return { ok: true };
  });

  /**
   * 删除 = move to the 回收站. Members stop seeing it at once (like 下架), but nothing is dropped, so
   * a mistaken delete can be restored. Their local copies are offered 重新上传 / 转为我的项目.
   * Still needs the code typed in, as before.
   */
  const binRow = async (teamId: string, pid: string) => {
    if (!UUID.test(pid)) throw notFound('项目不存在');
    const pr = (await db.query<{ code: string; name: string; deleted_at: Date | null }>(
      'SELECT code, name, deleted_at FROM team_projects WHERE id = $1 AND team_id = $2', [pid, teamId])).rows[0];
    if (!pr) throw notFound('项目不存在');
    return pr;
  };
  app.delete<{ Params: { id: string; pid: string }; Body: { confirm: string } }>('/api/v1/admin/teams/:id/projects/:pid', {
    schema: { body: { type: 'object', required: ['confirm'], properties: { confirm: { type: 'string', maxLength: 40 } } } },
  }, async (req) => {
    const { p, t } = await adminOf(req, req.params.id);
    const pr = await binRow(t.id, req.params.pid);
    if (pr.deleted_at) throw new TeamError(409, 'in_bin', '这个项目已经在回收站里了');
    if (req.body.confirm.trim().toUpperCase() !== pr.code.toUpperCase()) throw bad('输入的项目编号不对，项目没有删除', 'confirm_mismatch');
    await db.query('UPDATE team_projects SET deleted_at = now(), deleted_by = $2 WHERE id = $1', [req.params.pid, p.id]);
    await logTeam(t.id, req.params.pid, p, 'project.delete', { code: pr.code, name: pr.name }, req.ip);
    await audit(db, p, 'team.project.delete', `${t.name} / ${pr.code}`, {}, req.ip);
    return { ok: true, inBin: true };
  });

  /** Restore from the bin. Refused if a project with the same code was uploaded meanwhile. */
  app.post<{ Params: { id: string; pid: string } }>('/api/v1/admin/teams/:id/projects/:pid/restore', async (req) => {
    const { p, t } = await adminOf(req, req.params.id);
    const pr = await binRow(t.id, req.params.pid);
    if (!pr.deleted_at) throw new TeamError(409, 'not_in_bin', '这个项目不在回收站里');
    const clash = (await db.query<{ name: string }>(
      'SELECT name FROM team_projects WHERE team_id = $1 AND upper(code) = upper($2) AND deleted_at IS NULL AND id <> $3', [t.id, pr.code, req.params.pid])).rows[0];
    if (clash) throw new TeamError(409, 'code_taken', `团队里已经有人重新上传了编号 ${pr.code} 的项目「${clash.name}」，不能恢复成同一个编号。可以先删除那个，再恢复这个`);
    await db.query('UPDATE team_projects SET deleted_at = NULL, deleted_by = NULL WHERE id = $1', [req.params.pid]);
    await logTeam(t.id, req.params.pid, p, 'project.undelete', { code: pr.code, name: pr.name }, req.ip);
    await audit(db, p, 'team.project.undelete', `${t.name} / ${pr.code}`, {}, req.ip);
    return { ok: true };
  });

  /** 彻底删除: only from the bin, code typed again, rows and passwords gone for good. */
  app.post<{ Params: { id: string; pid: string }; Body: { confirm: string } }>('/api/v1/admin/teams/:id/projects/:pid/purge', {
    schema: { body: { type: 'object', required: ['confirm'], properties: { confirm: { type: 'string', maxLength: 40 } } } },
  }, async (req) => {
    const { p, t } = await adminOf(req, req.params.id);
    const pr = await binRow(t.id, req.params.pid);
    if (!pr.deleted_at) throw new TeamError(409, 'not_in_bin', '只能彻底删除回收站里的项目，请先删除');
    if (req.body.confirm.trim().toUpperCase() !== pr.code.toUpperCase()) throw bad('输入的项目编号不对，项目没有删除', 'confirm_mismatch');
    await db.query('DELETE FROM team_projects WHERE id = $1', [req.params.pid]);
    // project_id would be set NULL anyway, so keep the identity in the detail.
    await logTeam(t.id, null, p, 'project.purge', { code: pr.code, name: pr.name }, req.ip);
    await audit(db, p, 'team.project.purge', `${t.name} / ${pr.code}`, {}, req.ip);
    return { ok: true };
  });

  app.get<{ Params: { id: string }; Querystring: { limit?: string } }>('/api/v1/admin/teams/:id/log', async (req) => {
    const { t } = await adminOf(req, req.params.id);
    const limit = Math.min(500, Math.max(1, Number(req.query.limit ?? 200)));
    const log = (await db.query(
      `SELECT l.id, l.at, l.actor_name AS actor, l.action, l.detail, l.ip, p.name AS project, p.code AS "projectCode"
         FROM team_log l LEFT JOIN team_projects p ON p.id = l.project_id
        WHERE l.team_id = $1 ORDER BY l.id DESC LIMIT $2`, [t.id, limit])).rows;
    const access = (await db.query(
      `SELECT a.id, a.at, a.user_name AS "user", a.action, a.secrets, a.ip, p.name AS project, p.code AS "projectCode"
         FROM secret_access a LEFT JOIN team_projects p ON p.id = a.project_id
        WHERE a.team_id = $1 ORDER BY a.id DESC LIMIT $2`, [t.id, limit])).rows;
    return { log, access };
  });

  // ================================================================ helpers
  async function touchSync(teamId: string, userId: string) {
    await db.query('UPDATE team_members SET last_sync_at = now() WHERE team_id = $1 AND user_id = $2', [teamId, userId]);
  }
  /** Server-side view for planning. Secret `data` stays ciphertext here; only revisions are compared. */
  async function serverItems(pid: string): Promise<ServerItem[]> {
    const items = (await db.query<ServerItem>(
      `SELECT i.kind, i.key, i.data, i.revision, i.deleted, u.username AS "updatedBy", i.updated_at AS "updatedAt"
         FROM project_items i LEFT JOIN users u ON u.id = i.updated_by WHERE i.project_id = $1`, [pid])).rows;
    const secrets = (await db.query<any>(
      `SELECT s.key, s.ciphertext AS data, s.revision, s.deleted, u.username AS "updatedBy", s.updated_at AS "updatedAt"
         FROM team_secrets s LEFT JOIN users u ON u.id = s.updated_by WHERE s.project_id = $1`, [pid])).rows
      .map((s) => ({ ...s, kind: 'secret' as ItemKind }));
    return [...items, ...secrets].map((i) => ({ ...i, revision: Number(i.revision) }));
  }
  async function writeItem(t: Db, pid: string, it: ClientItem, rev: number, userId: string) {
    if (it.kind === 'secret') {
      const ct = it.deleted ? '' : sealed(() => box.encrypt(it.key, String(it.data ?? '')));
      await t.query(
        `INSERT INTO team_secrets(project_id, key, ciphertext, revision, deleted, key_version, updated_by, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,now())
         ON CONFLICT (project_id, key) DO UPDATE SET ciphertext = $3, revision = $4, deleted = $5, key_version = $6, updated_by = $7, updated_at = now()`,
        [pid, it.key, ct, rev, !!it.deleted, box.keyVersion, userId]);
      return;
    }
    await t.query(
      `INSERT INTO project_items(project_id, kind, key, data, revision, deleted, updated_by, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,now())
       ON CONFLICT (project_id, kind, key) DO UPDATE SET data = $4, revision = $5, deleted = $6, updated_by = $7, updated_at = now()`,
      [pid, it.kind, it.key, JSON.stringify(it.deleted ? null : it.data ?? null), rev, !!it.deleted, userId]);
  }
}

function isProd(data: unknown): boolean {
  const d = data as { envKind?: string; prod?: boolean } | null;
  return !!d && (d.envKind === 'prod' || d.prod === true);
}

/** Shape check for client items (kind / key / size). */
export function validateItems(items: unknown, allowDirty = false): ClientItem[] {
  if (!Array.isArray(items)) throw bad('items 必须是数组');
  if (items.length > MAX_ITEMS) throw bad('内容太多，超过单次同步上限');
  return items.map((raw, i) => {
    const it = raw as ClientItem;
    if (!it || typeof it !== 'object') throw bad(`第 ${i + 1} 项格式不对`);
    if (!KINDS.includes(it.kind)) throw bad(`第 ${i + 1} 项的类型不认识：${String(it.kind)}`);
    if (typeof it.key !== 'string' || !it.key || it.key.length > 200) throw bad(`第 ${i + 1} 项的 key 不合法`);
    if (it.kind === 'secret' && !it.deleted && it.data !== undefined && typeof it.data !== 'string') throw bad(`第 ${i + 1} 项（密码）必须是字符串`);
    const size = it.kind === 'secret' ? String(it.data ?? '').length : JSON.stringify(it.data ?? null).length;
    if (size > MAX_BLOB) throw bad(`第 ${i + 1} 项内容过大`);
    return { kind: it.kind, key: it.key, data: it.data, ...(allowDirty && it.dirty ? { dirty: true as const } : {}), ...(it.deleted ? { deleted: true } : {}) };
  });
}
