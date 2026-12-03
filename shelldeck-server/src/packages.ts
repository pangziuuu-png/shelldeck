import crypto from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Db } from './db.js';
import type { Storage } from './storage.js';
import { BadOffset, TooLarge } from './storage.js';
import { authenticate, audit, can, type Principal } from './auth.js';
import { parseRange, safeFileName } from './update.js';
import { TeamError } from './teams.js';

/**
 * 工具包 (design/v40-pkgs.html, migration 005): software and offline packages for ShellDeck clients.
 *
 *   Client (any signed-in account):
 *     GET  /api/v1/packages                      what I may see, newest ready version of each
 *     GET  /api/v1/packages/:vid/file/:name      download (Range = resume), counted once per full GET
 *   Admin (system admin, or token with pkg:publish):
 *     GET    /api/v1/admin/packages              everything incl. withdrawn + versions + counts
 *     POST   /api/v1/admin/packages              create {name, category, description, archs, url, postCmd, teamIds}
 *     PATCH  /api/v1/admin/packages/:id          edit the same fields / withdrawn
 *     DELETE /api/v1/admin/packages/:id          delete package + all files
 *     POST   /api/v1/admin/packages/:id/versions {version, fileName, size} -> version (status uploading)
 *     PUT    /api/v1/admin/package-versions/:vid/chunk?offset=N   raw bytes, appended at N
 *     POST   /api/v1/admin/package-versions/:vid/finish {sha256?}  server hashes, compares, marks ready
 *     PATCH  /api/v1/admin/package-versions/:vid {status: ready|withdrawn}
 *     DELETE /api/v1/admin/package-versions/:vid
 *
 * Big files go up in chunks (each <= CHUNK_MB) so an 8 GB AISS package survives a dropped connection:
 * GET the version, read `received`, continue from there. A chunk must start exactly at `received`.
 */
export const MAX_PKG_BYTES = 8 * 1024 * 1024 * 1024;
export const CHUNK_MB = 64;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CATS = ['pc', 'server', 'link'];
const ARCHS = ['win', 'x86_64', 'aarch64'];
const VERSION = /^[0-9A-Za-z][0-9A-Za-z._+-]{0,39}$/;

const err = (status: number, code: string, msg: string) => new TeamError(status, code, msg);
const bad = (m: string) => err(400, 'bad_request', m);
const notFound = (m = '工具包不存在') => err(404, 'not_found', m);

interface Deps { db: Db; storage: Storage; baseUrl: (req: FastifyRequest) => string }

export function registerPackages(app: FastifyInstance, { db, storage, baseUrl }: Deps) {
  const PATHS = ['/api/v1/packages', '/api/v1/admin/packages', '/api/v1/admin/package-versions'];
  app.addHook('onRequest', async (req) => {
    if (!PATHS.some((p) => req.url === p || req.url.startsWith(`${p}/`) || req.url.startsWith(`${p}?`))) return;
    req.principal = await authenticate(db, req.headers.authorization);
  });
  const signedIn = (req: FastifyRequest): Principal => {
    if (!req.principal) throw err(401, 'unauthorized', '请先登录');
    return req.principal;
  };
  const publisher = (req: FastifyRequest): Principal => {
    const p = signedIn(req);
    // The existing publish token (release:publish) can upload packages too, for tools/pkg-upload.js.
    if (!can(p, 'pkg:publish') && !can(p, 'release:publish')) throw err(403, 'forbidden', '只有管理员可以管理工具包');
    return p;
  };
  /** Team ids I'm in (non-archived). System admins and tokens see every package. */
  const myTeams = async (p: Principal): Promise<Set<string> | 'all'> => {
    if (p.role === 'admin' || p.kind === 'token') return 'all';
    const r = await db.query<{ team_id: string }>('SELECT m.team_id FROM team_members m JOIN teams t ON t.id = m.team_id WHERE m.user_id = $1 AND NOT t.archived', [p.id]);
    return new Set(r.rows.map((x) => x.team_id));
  };
  const visible = (teams: Set<string> | 'all', teamIds: string[] | null) =>
    teams === 'all' || !teamIds || !teamIds.length || teamIds.some((t) => teams.has(t));

  const fileUrl = (req: FastifyRequest, v: { id: string; file_name: string }) => `${baseUrl(req)}/api/v1/packages/${v.id}/file/${encodeURIComponent(v.file_name)}`;

  // ------------------------------------------------------------ client
  app.get('/api/v1/packages', async (req) => {
    const p = signedIn(req);
    const teams = await myTeams(p);
    const rows = (await db.query(
      `SELECT p.*, v.id AS vid, v.version, v.file_name, v.size, v.sha256, v.created_at AS v_at
         FROM packages p
         LEFT JOIN LATERAL (SELECT * FROM package_versions x WHERE x.package_id = p.id AND x.status = 'ready' ORDER BY x.created_at DESC LIMIT 1) v ON true
        WHERE NOT p.withdrawn ORDER BY p.category, lower(p.name)`)).rows;
    return {
      packages: rows
        .filter((r: any) => visible(teams, r.team_ids))
        // A file package with no ready version yet isn't offered.
        .filter((r: any) => r.category === 'link' ? !!r.url : !!r.vid)
        .map((r: any) => ({
          id: r.id, name: r.name, category: r.category, description: r.description, archs: r.archs,
          url: r.category === 'link' ? r.url : undefined, postCmd: r.post_cmd ?? undefined,
          version: r.vid ? { id: r.vid, version: r.version, fileName: r.file_name, size: Number(r.size), sha256: r.sha256, at: r.v_at, url: fileUrl(req, { id: r.vid, file_name: r.file_name }) } : undefined,
        })),
    };
  });

  app.get<{ Params: { vid: string; name: string } }>('/api/v1/packages/:vid/file/:name', async (req, reply) => {
    const p = signedIn(req);
    if (!UUID.test(req.params.vid)) throw notFound();
    const v = (await db.query(
      `SELECT v.*, p.team_ids, p.withdrawn FROM package_versions v JOIN packages p ON p.id = v.package_id WHERE v.id = $1`, [req.params.vid])).rows[0];
    if (!v || v.file_name !== req.params.name || v.status !== 'ready' || v.withdrawn) throw notFound();
    if (!visible(await myTeams(p), v.team_ids)) throw notFound();
    const size = Number(v.size);
    const ranges = parseRange(req.headers.range, size);
    reply.header('Accept-Ranges', 'bytes').header('Cache-Control', 'private, no-store')
      .header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(v.file_name)}`)
      .header('X-Content-Type-Options', 'nosniff').header('X-Sha256', v.sha256);
    if (ranges === 'invalid') return reply.code(416).header('Content-Range', `bytes */${size}`).send();
    // Count a download once: the first request (no Range, or a resume from 0).
    if (!ranges || (ranges.length === 1 && ranges[0].start === 0)) {
      const did = String(req.headers['x-device-id'] ?? '').slice(0, 64);
      await db.query('INSERT INTO package_downloads(version_id, user_id, device_id) VALUES ($1,$2,$3)', [v.id, p.kind === 'user' ? p.id : null, did || null]);
    }
    if (!ranges) return reply.type('application/octet-stream').header('Content-Length', size).send(storage.get(v.storage_key));
    if (ranges.length !== 1) throw bad('只支持单段 Range');
    const { start, end } = ranges[0];
    return reply.code(206).type('application/octet-stream').header('Content-Range', `bytes ${start}-${end}/${size}`)
      .header('Content-Length', end - start + 1).send(storage.get(v.storage_key, { start, end }));
  });

  // ------------------------------------------------------------ admin
  const pkgOut = (r: any, versions: any[] = [], downloads = 0) => ({
    id: r.id, name: r.name, category: r.category, description: r.description, archs: r.archs, url: r.url ?? undefined,
    postCmd: r.post_cmd ?? undefined, teamIds: r.team_ids ?? null, withdrawn: r.withdrawn, createdAt: r.created_at, updatedAt: r.updated_at,
    downloads,
    versions: versions.map((v) => ({ id: v.id, version: v.version, fileName: v.file_name, size: v.size === null ? null : Number(v.size), received: Number(v.received), sha256: v.sha256 ?? undefined, status: v.status, createdAt: v.created_at })),
  });
  const checkFields = (b: any, partial: boolean) => {
    const out: Record<string, unknown> = {};
    if (!partial || b.name !== undefined) {
      const n = String(b.name ?? '').trim();
      if (!n || n.length > 80) throw bad('名称 1-80 个字');
      out.name = n;
    }
    if (!partial || b.category !== undefined) {
      if (!CATS.includes(b.category)) throw bad('分类只能是 电脑上用 / 服务器上用 / 外部链接');
      out.category = b.category;
    }
    if (b.description !== undefined) out.description = String(b.description).slice(0, 500);
    if (b.archs !== undefined) {
      if (!Array.isArray(b.archs) || b.archs.some((a: any) => !ARCHS.includes(a))) throw bad('适用系统只能是 win / x86_64 / aarch64');
      out.archs = [...new Set(b.archs)];
    }
    if (b.url !== undefined) {
      const u = b.url === null || b.url === '' ? null : String(b.url);
      if (u && !/^https?:\/\/[^\s]{3,500}$/.test(u)) throw bad('外部链接要以 http:// 或 https:// 开头');
      out.url = u;
    }
    if (b.postCmd !== undefined) out.post_cmd = b.postCmd ? String(b.postCmd).slice(0, 500) : null;
    if (b.teamIds !== undefined) {
      if (b.teamIds !== null && (!Array.isArray(b.teamIds) || b.teamIds.some((t: any) => !UUID.test(t)))) throw bad('可见范围不对');
      out.team_ids = b.teamIds && b.teamIds.length ? b.teamIds : null;
    }
    if (b.withdrawn !== undefined) out.withdrawn = !!b.withdrawn;
    return out;
  };

  app.get('/api/v1/admin/packages', async (req) => {
    publisher(req);
    const ps = (await db.query('SELECT * FROM packages ORDER BY category, lower(name)')).rows;
    const vs = (await db.query('SELECT * FROM package_versions ORDER BY created_at DESC')).rows;
    const dl = (await db.query(`SELECT v.package_id, count(*)::int AS n FROM package_downloads d JOIN package_versions v ON v.id = d.version_id GROUP BY v.package_id`)).rows;
    const month = (await db.query(`SELECT count(*)::int AS n, count(DISTINCT coalesce(device_id, user_id::text))::int AS devices FROM package_downloads WHERE at > now() - interval '30 days'`)).rows[0];
    const used = vs.reduce((a: number, v: any) => a + Number(v.status === 'uploading' ? v.received : v.size ?? 0), 0);
    const teams = (await db.query('SELECT id, name FROM teams WHERE NOT archived ORDER BY name')).rows;
    return {
      packages: ps.map((p: any) => pkgOut(p, vs.filter((v: any) => v.package_id === p.id), dl.find((d: any) => d.package_id === p.id)?.n ?? 0)),
      stats: { packages: ps.length, files: ps.filter((p: any) => p.category !== 'link').length, links: ps.filter((p: any) => p.category === 'link').length, bytes: used, monthDownloads: month.n, monthDevices: month.devices },
      teams, chunkMb: CHUNK_MB, maxBytes: MAX_PKG_BYTES,
    };
  });

  app.post<{ Body: any }>('/api/v1/admin/packages', async (req) => {
    const p = publisher(req);
    const f = checkFields(req.body ?? {}, false);
    if (f.category === 'link' && !f.url) throw bad('外部链接要填地址');
    if (f.category !== 'link') f.url = null;
    const id = crypto.randomUUID();
    try {
      await db.query(
        `INSERT INTO packages(id, name, category, description, archs, url, post_cmd, team_ids, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [id, f.name, f.category, f.description ?? '', f.archs ?? [], f.url ?? null, f.post_cmd ?? null, f.team_ids ?? null, p.kind === 'user' ? p.id : null]);
    } catch (e: any) {
      if (e.code === '23505' || /unique|duplicate/i.test(e.message)) throw err(409, 'exists', `已经有叫「${f.name}」的工具包了，给它上传新版本就行`);
      throw e;
    }
    await audit(db, p, 'package.create', String(f.name), { category: f.category }, req.ip);
    return pkgOut((await db.query('SELECT * FROM packages WHERE id = $1', [id])).rows[0]);
  });

  const getPkg = async (id: string) => {
    if (!UUID.test(id)) throw notFound();
    const r = (await db.query('SELECT * FROM packages WHERE id = $1', [id])).rows[0];
    if (!r) throw notFound();
    return r;
  };
  const getVer = async (vid: string) => {
    if (!UUID.test(vid)) throw notFound('版本不存在');
    const r = (await db.query('SELECT v.*, p.name AS pkg_name FROM package_versions v JOIN packages p ON p.id = v.package_id WHERE v.id = $1', [vid])).rows[0];
    if (!r) throw notFound('版本不存在');
    return r;
  };

  app.patch<{ Params: { id: string }; Body: any }>('/api/v1/admin/packages/:id', async (req) => {
    const p = publisher(req);
    const cur = await getPkg(req.params.id);
    const f = checkFields(req.body ?? {}, true);
    const cat = (f.category as string) ?? cur.category;
    if (cat === 'link' && !(f.url ?? cur.url)) throw bad('外部链接要填地址');
    const keys = Object.keys(f);
    if (keys.length) {
      const sets = keys.map((k, i) => `${k} = $${i + 2}`).join(', ');
      try {
        await db.query(`UPDATE packages SET ${sets}, updated_at = now() WHERE id = $1`, [cur.id, ...keys.map((k) => f[k])]);
      } catch (e: any) {
        if (e.code === '23505' || /unique|duplicate/i.test(e.message)) throw err(409, 'exists', '这个名称已经被别的工具包用了');
        throw e;
      }
    }
    await audit(db, p, 'package.update', cur.name, f, req.ip);
    return pkgOut(await getPkg(cur.id));
  });

  app.delete<{ Params: { id: string } }>('/api/v1/admin/packages/:id', async (req) => {
    const p = publisher(req);
    const cur = await getPkg(req.params.id);
    const vs = (await db.query('SELECT storage_key FROM package_versions WHERE package_id = $1', [cur.id])).rows;
    await db.query('DELETE FROM packages WHERE id = $1', [cur.id]);
    for (const v of vs) if (v.storage_key) await storage.remove(v.storage_key);
    await audit(db, p, 'package.delete', cur.name, { versions: vs.length }, req.ip);
    return { ok: true };
  });

  app.post<{ Params: { id: string }; Body: { version: string; fileName: string; size: number } }>('/api/v1/admin/packages/:id/versions', async (req) => {
    const p = publisher(req);
    const pkg = await getPkg(req.params.id);
    if (pkg.category === 'link') throw bad('外部链接没有文件版本');
    const { version, fileName, size } = req.body ?? ({} as any);
    if (!VERSION.test(String(version ?? ''))) throw bad('版本号只能用字母、数字和 . _ + -');
    if (!safeFileName(String(fileName ?? ''))) throw bad('文件名不合法');
    if (!(Number.isSafeInteger(size) && size > 0 && size <= MAX_PKG_BYTES)) throw bad(`文件大小不对（最大 ${MAX_PKG_BYTES / 1024 ** 3} GB）`);
    // Re-uploading the same version that never finished: reuse it so the upload can resume.
    const same = (await db.query('SELECT * FROM package_versions WHERE package_id = $1 AND version = $2', [pkg.id, version])).rows[0];
    if (same) {
      if (same.status !== 'uploading') throw err(409, 'exists', `${pkg.name} 已经有 ${version} 了，换一个版本号`);
      if (same.file_name !== fileName || Number(same.size) !== size) throw err(409, 'exists', `${version} 正在上传另一个文件，先删掉那个未完成的版本`);
      return { id: same.id, received: Number(same.received), chunkMb: CHUNK_MB };
    }
    const id = crypto.randomUUID();
    const key = `packages/${pkg.id}/${id}-${crypto.randomBytes(4).toString('hex')}`;
    await db.query(
      `INSERT INTO package_versions(id, package_id, version, file_name, storage_key, size, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [id, pkg.id, version, fileName, key, size, p.kind === 'user' ? p.id : null]);
    await audit(db, p, 'package.version', `${pkg.name} ${version}`, { fileName, size }, req.ip);
    return { id, received: 0, chunkMb: CHUNK_MB };
  });

  app.put<{ Params: { vid: string }; Querystring: { offset: string } }>('/api/v1/admin/package-versions/:vid/chunk', {
    bodyLimit: (CHUNK_MB + 1) * 1024 * 1024,
  }, async (req) => {
    publisher(req);
    const v = await getVer(req.params.vid);
    if (v.status !== 'uploading') throw err(409, 'not_uploading', '这个版本已经传完了');
    const offset = Number(req.query.offset);
    if (!Number.isSafeInteger(offset) || offset < 0) throw bad('offset 不对');
    try {
      const got = await storage.append(v.storage_key, offset, req.body as any, Number(v.size));
      await db.query('UPDATE package_versions SET received = $2 WHERE id = $1', [v.id, got]);
      return { received: got };
    } catch (e) {
      if (e instanceof BadOffset) throw err(409, 'offset', `${e.message}，从这里继续`);
      if (e instanceof TooLarge) throw err(413, 'too_large', '超过了创建版本时填的大小');
      throw e;
    }
  });

  app.post<{ Params: { vid: string }; Body: { sha256?: string } }>('/api/v1/admin/package-versions/:vid/finish', async (req) => {
    const p = publisher(req);
    const v = await getVer(req.params.vid);
    if (v.status !== 'uploading') return { id: v.id, status: v.status, sha256: v.sha256 };
    const have = (await storage.size(v.storage_key)) ?? 0;
    if (have !== Number(v.size)) throw err(409, 'incomplete', `还没传完：${have} / ${v.size} 字节`);
    const sum = await storage.sha256(v.storage_key);
    const want = req.body?.sha256 ? String(req.body.sha256).toLowerCase() : null;
    if (want && want !== sum) {
      await storage.remove(v.storage_key);
      await db.query('UPDATE package_versions SET received = 0 WHERE id = $1', [v.id]);
      throw err(400, 'checksum', '上传后校验值不一致，文件在传输中损坏了，已清掉，请重新上传');
    }
    await db.query(`UPDATE package_versions SET status = 'ready', sha256 = $2, received = size WHERE id = $1`, [v.id, sum]);
    await db.query('UPDATE packages SET updated_at = now() WHERE id = $1', [v.package_id]);
    await audit(db, p, 'package.ready', `${v.pkg_name} ${v.version}`, { sha256: sum }, req.ip);
    return { id: v.id, status: 'ready', sha256: sum };
  });

  app.patch<{ Params: { vid: string }; Body: { status: string } }>('/api/v1/admin/package-versions/:vid', async (req) => {
    const p = publisher(req);
    const v = await getVer(req.params.vid);
    const st = req.body?.status;
    if (st !== 'ready' && st !== 'withdrawn') throw bad('状态只能是 ready / withdrawn');
    if (v.status === 'uploading') throw err(409, 'uploading', '还没传完，不能改状态');
    await db.query('UPDATE package_versions SET status = $2 WHERE id = $1', [v.id, st]);
    await audit(db, p, st === 'withdrawn' ? 'package.withdraw' : 'package.restore', `${v.pkg_name} ${v.version}`, {}, req.ip);
    return { id: v.id, status: st };
  });

  app.delete<{ Params: { vid: string } }>('/api/v1/admin/package-versions/:vid', async (req) => {
    const p = publisher(req);
    const v = await getVer(req.params.vid);
    await db.query('DELETE FROM package_versions WHERE id = $1', [v.id]);
    if (v.storage_key) await storage.remove(v.storage_key);
    await audit(db, p, 'package.version.delete', `${v.pkg_name} ${v.version}`, {}, req.ip);
    return { ok: true };
  });
}
