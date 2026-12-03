import crypto from 'node:crypto';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import semver from 'semver';
import type { Db } from './db.js';
import type { Storage } from './storage.js';
import { TooLarge } from './storage.js';
import type { Config } from './config.js';
import { authenticate, audit, can, hashPassword, login, logout, newToken, sha256, weakPassword, type Principal } from './auth.js';
import { DEVICE_ID, PLATFORMS, decide, inRollout, parseRange, safeFileName, updateYml, validVersion, type FileRow, type ReleaseRow } from './update.js';
import { registerAdminUi } from './ui.js';
import { registerTeams, TeamError } from './teams.js';
import { SecretBox } from './secretbox.js';
import { registerPackages } from './packages.js';

/**
 * HTTP API.
 *   Public (clients):  GET /api/v1/update/check, GET /update/:platform/:channel/latest.yml,
 *                      GET /files/:fileId/:name (Range supported), GET /healthz
 *   Admin:             /api/v1/auth/*, /api/v1/admin/* (Bearer session; publish also via API token)
 * Error bodies are { error: { code, message } } with a Chinese message for the UI.
 */
/** `box` encrypts team secrets; defaults to SECRET_KEY from the environment. */
export interface Deps { db: Db; storage: Storage; config: Config; box?: SecretBox }

class HttpError extends Error { constructor(public status: number, public code: string, message: string) { super(message); } }
const bad = (msg: string, code = 'bad_request') => new HttpError(400, code, msg);
const notFound = (msg = '不存在') => new HttpError(404, 'not_found', msg);
const uuid = () => crypto.randomUUID();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

declare module 'fastify' { interface FastifyRequest { principal: Principal | null } }

export function buildApp({ db, storage, config, box = SecretBox.fromEnv() }: Deps): FastifyInstance {
  const app = Fastify({
    // Trust only the nearest N proxy hops (nginx): the client IP is the address nginx saw, and
    // whatever a client wrote into X-Forwarded-For itself is ignored (see Config.trustProxy).
    trustProxy: config.trustProxy === false ? false : (_addr: string, i: number) => i < Number(config.trustProxy),
    bodyLimit: 1024 * 1024,
    logger: process.env.NODE_ENV === 'test' ? false : { level: 'info', redact: ['req.headers.authorization', 'req.headers.cookie'] },
  });
  app.decorateRequest('principal', null);

  // Uploads are streamed straight to storage, never buffered.
  app.addContentTypeParser('application/octet-stream', (_req, payload, done) => done(null, payload));

  app.setErrorHandler((err: any, req, reply) => {
    if (err instanceof HttpError || err instanceof TeamError) return reply.code(err.status).send({ error: { code: err.code, message: err.message } });
    if (err instanceof TooLarge) return reply.code(413).send({ error: { code: 'too_large', message: err.message } });
    if (err.validation || err.statusCode === 400) return reply.code(400).send({ error: { code: 'bad_request', message: '请求格式不对' } });
    if (err.statusCode === 413) return reply.code(413).send({ error: { code: 'too_large', message: '请求体太大' } });
    req.log.error(err);
    return reply.code(500).send({ error: { code: 'internal', message: '服务器内部错误' } });
  });

  const baseUrl = (req: FastifyRequest) => config.publicUrl || `${req.protocol}://${req.host}`;
  const fileUrl = (req: FastifyRequest, f: FileRow) => `${baseUrl(req)}/files/${f.id}/${encodeURIComponent(f.file_name)}`;
  /** Versioned URL for the update feed, so electron-updater can derive old/new blockmap URLs. */
  const dlUrl = (req: FastifyRequest, r: ReleaseRow, f: FileRow) => `${baseUrl(req)}/dl/${r.platform}/${r.version}/${encodeURIComponent(f.file_name)}`;

  // Simple fixed-window limiter for login (per IP + username) to slow down guessing.
  const hits = new Map<string, { n: number; reset: number }>();
  const limited = (key: string, max: number, windowMs: number) => {
    const now = Date.now();
    const h = hits.get(key);
    if (!h || h.reset < now) { hits.set(key, { n: 1, reset: now + windowMs }); if (hits.size > 10000) hits.clear(); return false; }
    h.n++;
    return h.n > max;
  };

  const auth = (scope: string) => async (req: FastifyRequest) => {
    req.principal = await authenticate(db, req.headers.authorization);
    if (!req.principal) throw new HttpError(401, 'unauthorized', '请先登录');
    if (!can(req.principal, scope)) throw new HttpError(403, 'forbidden', '没有权限');
  };

  // ------------------------------------------------------------ health
  app.get('/healthz', async () => { await db.query('SELECT 1'); return { ok: true }; });

  // ------------------------------------------------------------ public: update check
  const platformOk = (p: string) => (PLATFORMS as readonly string[]).includes(p);
  const releasesFor = async (platform: string) =>
    (await db.query<ReleaseRow>('SELECT * FROM releases WHERE platform = $1', [platform])).rows;
  const filesOf = async (releaseId: string) =>
    (await db.query<FileRow>('SELECT * FROM release_files WHERE release_id = $1', [releaseId])).rows;

  /** Record an anonymous device; ignores malformed ids instead of failing the check. */
  const seen = async (deviceId: string | null, v: string, channel: string, platform: string, portable: boolean) => {
    if (!deviceId) return;
    await db.query(
      `INSERT INTO devices(id, version, channel, platform, portable) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (id) DO UPDATE SET last_seen = now(), version = $2, channel = $3, platform = $4, portable = $5`,
      [deviceId, v, channel, platform, portable]);
  };

  const clientOf = (q: any, headers: Record<string, unknown>) => {
    const version = String(q.version ?? '');
    const channel = q.channel === 'beta' ? 'beta' : 'stable';
    const platform = String(q.platform ?? 'win-x64');
    const did = String(q.device ?? headers['x-device-id'] ?? '');
    return { version, channel, platform, deviceId: DEVICE_ID.test(did) ? did : null, portable: q.portable === '1' || q.portable === 'true' };
  };

  // ShellDeck's own check: JSON with mandatory flag, notes and download links (portable gets its exe).
  app.get('/api/v1/update/check', async (req) => {
    const c = clientOf(req.query, req.headers);
    if (!validVersion(c.version)) throw bad('version 参数不对');
    if (!platformOk(c.platform)) throw bad('不支持的平台');
    await seen(c.deviceId, c.version, c.channel, c.platform, c.portable);
    const d = decide(await releasesFor(c.platform), c);
    if (!d.release) return { update: false, current: c.version, mandatory: d.mandatory, minVersion: d.minVersion };
    const files = await filesOf(d.release.id);
    const pick = (k: FileRow['kind']) => files.find((f) => f.kind === k);
    const main = c.portable ? pick('portable') : pick('nsis');
    return {
      update: true,
      current: c.version,
      version: d.release.version,
      channel: d.release.channel,
      notes: d.release.notes,
      publishedAt: d.release.published_at,
      mandatory: d.mandatory,
      minVersion: d.minVersion,
      file: main ? { name: main.file_name, size: Number(main.size), sha512: main.sha512, url: fileUrl(req, main) } : null,
      // electron-updater feed for this device (rollout already decided above).
      feed: `${baseUrl(req)}/update/${c.platform}/${c.channel}${c.deviceId ? `?device=${c.deviceId}` : ''}`,
    };
  });

  // electron-updater "generic" provider: GET <feed>/latest.yml (stable) or /beta.yml (beta channel).
  app.get<{ Params: { platform: string; channel: string; file: string } }>('/update/:platform/:channel/:file', async (req, reply) => {
    const { platform, channel, file } = req.params;
    if (!platformOk(platform) || !['stable', 'beta'].includes(channel) || !/^(latest|beta)\.yml$/.test(file)) throw notFound();
    const q = req.query as any;
    const version = validVersion(q.version) ? q.version : String(req.headers['x-client-version'] ?? '0.0.0');
    const did = String(q.device ?? req.headers['x-device-id'] ?? '');
    const deviceId = DEVICE_ID.test(did) ? did : null;
    const d = decide(await releasesFor(platform), { version: validVersion(version) ? version : '0.0.0', channel, deviceId });
    // With nothing to offer, serve the client's own version so electron-updater reports "up to date".
    let rel = d.release;
    if (!rel) {
      const live = (await releasesFor(platform)).filter((r) => r.status === 'published' && (channel === 'beta' || r.channel === 'stable') && semver.valid(r.version) && semver.lte(r.version, version || '0.0.0'))
        .sort((a, b) => semver.rcompare(a.version, b.version));
      rel = live[0] ?? null;
    }
    if (!rel) throw notFound('还没有发布任何版本');
    reply.header('Cache-Control', 'no-store').type('text/yaml; charset=utf-8');
    return updateYml(rel, await filesOf(rel.id), (f) => dlUrl(req, rel!, f), d.mandatory);
  });

  /**
   * Versioned download path: /dl/<platform>/<version>/<file name>. electron-updater derives the blockmap
   * URLs from the installer URL (appends ".blockmap", and swaps the version for the old one), so files must
   * be addressable by version + name. Stable releases win over beta when both have the same version.
   */
  app.get<{ Params: { platform: string; version: string; name: string } }>('/dl/:platform/:version/:name', async (req, reply) => {
    const { platform, version, name } = req.params;
    if (!platformOk(platform) || !validVersion(version) || !safeFileName(name)) throw notFound();
    const f = (await db.query(
      `SELECT f.*, r.status FROM release_files f JOIN releases r ON r.id = f.release_id
        WHERE r.platform = $1 AND r.version = $2 AND f.file_name = $3 AND r.status IN ('published','paused')
        ORDER BY (r.channel = 'stable') DESC LIMIT 1`, [platform, version, name])).rows[0];
    if (!f) throw notFound();
    return serveFile(req, reply, f);
  });

  // Downloads, with Range (electron-updater differential download uses multi-range requests).
  app.get<{ Params: { id: string; name: string } }>('/files/:id/:name', async (req, reply) => {
    if (!UUID.test(req.params.id)) throw notFound();
    const f = (await db.query(
      `SELECT f.*, r.status FROM release_files f JOIN releases r ON r.id = f.release_id WHERE f.id = $1`, [req.params.id])).rows[0];
    // Withdrawn releases stop being downloadable; paused ones stay downloadable for devices mid-update.
    if (!f || f.file_name !== req.params.name || f.status === 'withdrawn' || f.status === 'draft') throw notFound();
    return serveFile(req, reply, f);
  });

  async function serveFile(req: FastifyRequest, reply: any, f: any) {
    const size = Number(f.size);
    const ranges = parseRange(req.headers.range, size);
    reply.header('Accept-Ranges', 'bytes').header('Cache-Control', 'public, max-age=31536000, immutable')
      .header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(f.file_name)}`)
      .header('X-Content-Type-Options', 'nosniff');
    if (ranges === 'invalid') return reply.code(416).header('Content-Range', `bytes */${size}`).send();
    const did = String(req.headers['x-device-id'] ?? '');
    if (!ranges && f.kind !== 'blockmap') {
      await db.query('INSERT INTO downloads(file_id, device_id, bytes) VALUES ($1,$2,$3)', [f.id, DEVICE_ID.test(did) ? did : null, size]);
    }
    if (!ranges) return reply.type('application/octet-stream').header('Content-Length', size).send(storage.get(f.storage_key));
    if (ranges.length === 1) {
      const { start, end } = ranges[0];
      return reply.code(206).type('application/octet-stream').header('Content-Range', `bytes ${start}-${end}/${size}`)
        .header('Content-Length', end - start + 1).send(storage.get(f.storage_key, { start, end }));
    }
    // multipart/byteranges
    const boundary = crypto.randomBytes(12).toString('hex');
    const { PassThrough } = await import('node:stream');
    const out = new PassThrough();
    reply.code(206).type(`multipart/byteranges; boundary=${boundary}`);
    (async () => {
      try {
        for (const { start, end } of ranges) {
          out.write(`\r\n--${boundary}\r\nContent-Type: application/octet-stream\r\nContent-Range: bytes ${start}-${end}/${size}\r\n\r\n`);
          for await (const chunk of storage.get(f.storage_key, { start, end })) if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
        }
        out.end(`\r\n--${boundary}--\r\n`);
      } catch (e) { out.destroy(e as Error); }
    })();
    return reply.send(out);
  }

  // ------------------------------------------------------------ auth
  app.post<{ Body: { username: string; password: string } }>('/api/v1/auth/login', {
    schema: { body: { type: 'object', required: ['username', 'password'], properties: { username: { type: 'string', maxLength: 64 }, password: { type: 'string', maxLength: 200 } } } },
  }, async (req) => {
    const { username, password } = req.body;
    if (limited(`login:${req.ip}`, 20, 60_000) || limited(`login:${req.ip}:${username}`, 8, 60_000)) throw new HttpError(429, 'rate_limited', '尝试太频繁，请稍后再试');
    const r = await login(db, username, password, config.sessionHours, { ip: req.ip, ua: String(req.headers['user-agent'] ?? '') });
    if (!r.ok) {
      await audit(db, null, 'login.fail', username, { reason: r.reason }, req.ip);
      if (r.reason === 'locked') throw new HttpError(423, 'locked', `登录失败次数太多，账号锁定到 ${r.until!.toLocaleTimeString('zh-CN', { hour12: false })}`);
      if (r.reason === 'disabled') throw new HttpError(403, 'disabled', '账号已停用');
      throw new HttpError(401, 'bad_credentials', '用户名或密码不对');
    }
    await audit(db, { kind: 'user', id: r.user.id, name: r.user.username, role: r.user.role as any, scopes: [] }, 'login', r.user.username, {}, req.ip);
    return { token: r.token, expiresAt: r.expiresAt, user: r.user };
  });

  app.post('/api/v1/auth/logout', async (req) => { await logout(db, req.headers.authorization); return { ok: true }; });

  app.get('/api/v1/auth/me', { preHandler: auth('self') }, async (req) => {
    const p = req.principal!;
    if (p.kind !== 'user') return { kind: 'token', name: p.name, scopes: p.scopes };
    const u = (await db.query('SELECT id, username, display_name, role, last_login_at FROM users WHERE id = $1', [p.id])).rows[0];
    return { kind: 'user', id: u.id, username: u.username, displayName: u.display_name, role: u.role, lastLoginAt: u.last_login_at };
  });

  app.post<{ Body: { oldPassword: string; newPassword: string } }>('/api/v1/auth/password', {
    preHandler: auth('self'),
    schema: { body: { type: 'object', required: ['oldPassword', 'newPassword'], properties: { oldPassword: { type: 'string', maxLength: 200 }, newPassword: { type: 'string', maxLength: 200 } } } },
  }, async (req) => {
    const p = req.principal!;
    if (p.kind !== 'user') throw new HttpError(403, 'forbidden', '令牌不能改密码');
    const u = (await db.query('SELECT username, password_hash FROM users WHERE id = $1', [p.id])).rows[0];
    const r = await login(db, u.username, req.body.oldPassword, 0.001, { ip: req.ip, ua: '' });
    if (!r.ok) throw new HttpError(401, 'bad_credentials', '原密码不对');
    const weak = weakPassword(req.body.newPassword);
    if (weak) throw bad(weak, 'weak_password');
    await db.tx(async (t) => {
      await t.query('UPDATE users SET password_hash = $2 WHERE id = $1', [p.id, await hashPassword(req.body.newPassword)]);
      // Sign out everywhere else (keep the current session).
      await t.query('DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2', [p.id, sha256(/^Bearer\s+(\S+)/i.exec(req.headers.authorization!)![1])]);
    });
    await audit(db, p, 'password.change', p.name, {}, req.ip);
    return { ok: true };
  });

  // ------------------------------------------------------------ admin: releases
  const admin = auth('admin');
  const releaseOut = (r: any, files: FileRow[] = []) => ({
    id: r.id, version: r.version, channel: r.channel, platform: r.platform, notes: r.notes, status: r.status,
    rollout: r.rollout, minVersion: r.min_version, createdAt: r.created_at, publishedAt: r.published_at,
    files: files.map((f) => ({ id: f.id, kind: f.kind, name: f.file_name, size: Number(f.size), sha512: f.sha512 })),
  });
  const getRelease = async (id: string) => {
    if (!UUID.test(id)) throw notFound('版本不存在');
    const r = (await db.query('SELECT * FROM releases WHERE id = $1', [id])).rows[0];
    if (!r) throw notFound('版本不存在');
    return r;
  };

  app.get('/api/v1/admin/releases', { preHandler: admin }, async (req) => {
    const q = req.query as any;
    const rows = (await db.query(
      `SELECT r.*, COALESCE((SELECT count(*) FROM devices d WHERE d.version = r.version AND d.last_seen > now() - interval '30 days'), 0) AS devices
         FROM releases r WHERE ($1::text IS NULL OR r.channel = $1) ORDER BY r.created_at DESC LIMIT 200`, [q.channel ?? null])).rows;
    const files = rows.length ? (await db.query<FileRow>('SELECT * FROM release_files WHERE release_id = ANY($1::uuid[])', [rows.map((r) => r.id)])).rows : [];
    return rows.map((r) => ({ ...releaseOut(r, files.filter((f) => f.release_id === r.id)), devices: Number(r.devices) }));
  });

  app.get<{ Params: { id: string } }>('/api/v1/admin/releases/:id', { preHandler: admin }, async (req) => {
    const r = await getRelease(req.params.id);
    return releaseOut(r, await filesOf(r.id));
  });

  // Create a draft (publish token may do this too).
  app.post<{ Body: { version: string; channel?: string; platform?: string; notes?: string; minVersion?: string | null } }>('/api/v1/admin/releases', {
    preHandler: auth('release:publish'),
    schema: { body: { type: 'object', required: ['version'], properties: { version: { type: 'string' }, channel: { type: 'string' }, platform: { type: 'string' }, notes: { type: 'string', maxLength: 20000 }, minVersion: { type: ['string', 'null'] } } } },
  }, async (req) => {
    const b = req.body;
    if (!validVersion(b.version)) throw bad('版本号格式不对，例如 0.21.0');
    const channel = b.channel ?? 'stable';
    if (!['stable', 'beta'].includes(channel)) throw bad('渠道只能是 stable 或 beta');
    const platform = b.platform ?? 'win-x64';
    if (!platformOk(platform)) throw bad('不支持的平台');
    if (b.minVersion && (!validVersion(b.minVersion) || semver.gt(b.minVersion, b.version))) throw bad('强制升级版本不能高于本版本');
    const id = uuid();
    try {
      await db.query('INSERT INTO releases(id, version, channel, platform, notes, min_version, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [id, b.version, channel, platform, b.notes ?? '', b.minVersion ?? null, req.principal!.kind === 'user' ? req.principal!.id : null]);
    } catch (e: any) {
      if (e.code === '23505' || /unique|duplicate/i.test(e.message)) throw new HttpError(409, 'exists', `${channel} 渠道已经有 ${b.version} 了`);
      throw e;
    }
    await audit(db, req.principal, 'release.create', `${b.version}/${channel}`, { platform }, req.ip);
    return releaseOut((await db.query('SELECT * FROM releases WHERE id = $1', [id])).rows[0]);
  });

  // Upload one file of a draft: PUT body = raw bytes, ?kind=nsis|blockmap|portable&name=<file name>.
  app.put<{ Params: { id: string }; Querystring: { kind: string; name: string; sha512?: string } }>('/api/v1/admin/releases/:id/files', {
    preHandler: auth('release:publish'),
    bodyLimit: config.maxUploadMb * 1024 * 1024,
  }, async (req) => {
    const r = await getRelease(req.params.id);
    if (r.status !== 'draft') throw new HttpError(409, 'not_draft', '只有草稿可以上传文件，已发布的版本请新建一个版本号');
    const { kind, name, sha512 } = req.query;
    if (!['nsis', 'blockmap', 'portable'].includes(kind)) throw bad('kind 只能是 nsis / blockmap / portable');
    if (!safeFileName(name)) throw bad('文件名不合法');
    if (kind === 'blockmap' ? !name.endsWith('.blockmap') : !name.toLowerCase().endsWith('.exe')) throw bad('文件类型和扩展名对不上');
    const key = `releases/${r.id}/${kind}-${crypto.randomBytes(6).toString('hex')}`;
    const put = await storage.put(key, req.body as any, config.maxUploadMb * 1024 * 1024);
    if (put.size === 0) { await storage.remove(key); throw bad('文件是空的'); }
    // Optional end-to-end check from the publish script.
    if (sha512 && sha512 !== put.sha512) { await storage.remove(key); throw bad('上传后校验值不一致，可能传输中损坏，请重传', 'checksum'); }
    const old = (await db.query('SELECT storage_key FROM release_files WHERE release_id = $1 AND kind = $2', [r.id, kind])).rows[0];
    await db.query(
      `INSERT INTO release_files(id, release_id, kind, file_name, storage_key, size, sha512) VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (release_id, kind) DO UPDATE SET file_name = $4, storage_key = $5, size = $6, sha512 = $7, created_at = now()`,
      [uuid(), r.id, kind, name, key, put.size, put.sha512]);
    if (old) await storage.remove(old.storage_key);
    await audit(db, req.principal, 'release.upload', `${r.version}/${r.channel}`, { kind, name, size: put.size }, req.ip);
    return { kind, name, size: put.size, sha512: put.sha512 };
  });

  app.patch<{ Params: { id: string }; Body: { notes?: string; rollout?: number; minVersion?: string | null; status?: string } }>('/api/v1/admin/releases/:id', {
    preHandler: admin,
    schema: { body: { type: 'object', properties: { notes: { type: 'string', maxLength: 20000 }, rollout: { type: 'integer', minimum: 0, maximum: 100 }, minVersion: { type: ['string', 'null'] }, status: { type: 'string' } } } },
  }, async (req) => {
    const r = await getRelease(req.params.id);
    const b = req.body;
    if (b.minVersion && (!validVersion(b.minVersion) || semver.gt(b.minVersion, r.version))) throw bad('强制升级版本不能高于本版本');
    // Allowed transitions; draft -> published goes through /publish (checks files).
    const moves: Record<string, string[]> = { published: ['paused', 'withdrawn'], paused: ['published', 'withdrawn'], withdrawn: [], draft: ['withdrawn'] };
    if (b.status && b.status !== r.status && !moves[r.status].includes(b.status)) throw new HttpError(409, 'bad_status', `不能从「${r.status}」改成「${b.status}」`);
    await db.query(
      `UPDATE releases SET notes = COALESCE($2, notes), rollout = COALESCE($3, rollout),
         min_version = CASE WHEN $4::boolean THEN $5 ELSE min_version END, status = COALESCE($6, status) WHERE id = $1`,
      [r.id, b.notes ?? null, b.rollout ?? null, 'minVersion' in b, b.minVersion ?? null, b.status ?? null]);
    await audit(db, req.principal, 'release.update', `${r.version}/${r.channel}`, b, req.ip);
    return releaseOut((await db.query('SELECT * FROM releases WHERE id = $1', [r.id])).rows[0], await filesOf(r.id));
  });

  app.post<{ Params: { id: string }; Body: { rollout?: number } }>('/api/v1/admin/releases/:id/publish', {
    preHandler: auth('release:publish'),
    schema: { body: { type: ['object', 'null'], properties: { rollout: { type: 'integer', minimum: 0, maximum: 100 } } } },
  }, async (req) => {
    const r = await getRelease(req.params.id);
    if (r.status !== 'draft') throw new HttpError(409, 'not_draft', '这个版本已经发布过了');
    const files = await filesOf(r.id);
    if (!files.some((f) => f.kind === 'nsis')) throw bad('还没上传安装包（nsis）', 'missing_installer');
    for (const f of files) if ((await storage.size(f.storage_key)) !== Number(f.size)) throw new HttpError(409, 'file_missing', `文件 ${f.file_name} 在存储里丢失，请重传`);
    const rollout = req.body?.rollout ?? 100;
    await db.query(`UPDATE releases SET status = 'published', rollout = $2, published_at = now() WHERE id = $1`, [r.id, rollout]);
    await audit(db, req.principal, 'release.publish', `${r.version}/${r.channel}`, { rollout }, req.ip);
    return releaseOut((await db.query('SELECT * FROM releases WHERE id = $1', [r.id])).rows[0], files);
  });

  // Drafts can be deleted outright (files too); published ones are withdrawn instead, for the audit trail.
  app.delete<{ Params: { id: string } }>('/api/v1/admin/releases/:id', { preHandler: admin }, async (req) => {
    const r = await getRelease(req.params.id);
    if (r.status !== 'draft') throw new HttpError(409, 'not_draft', '已发布的版本不能删除，可以「撤回」');
    const files = await filesOf(r.id);
    await db.query('DELETE FROM releases WHERE id = $1', [r.id]);
    for (const f of files) await storage.remove(f.storage_key);
    await audit(db, req.principal, 'release.delete', `${r.version}/${r.channel}`, {}, req.ip);
    return { ok: true };
  });

  // ------------------------------------------------------------ admin: stats
  app.get('/api/v1/admin/stats', { preHandler: admin }, async (req) => {
    const days = Math.min(365, Math.max(1, Number((req.query as any).days ?? 30)));
    const byVersion = (await db.query(
      `SELECT version, channel, count(*)::int AS n, sum(CASE WHEN portable THEN 1 ELSE 0 END)::int AS portable
         FROM devices WHERE last_seen > now() - make_interval(days => $1) GROUP BY version, channel`, [days])).rows
      .sort((a, b) => (semver.valid(a.version) && semver.valid(b.version) ? semver.rcompare(a.version, b.version) : 0));
    const total = byVersion.reduce((s, r) => s + r.n, 0);
    const active7 = (await db.query(`SELECT count(*)::int AS n FROM devices WHERE last_seen > now() - interval '7 days'`)).rows[0].n;
    const downloads = (await db.query(
      `SELECT r.version, r.channel, count(dl.id)::int AS n FROM downloads dl JOIN release_files f ON f.id = dl.file_id JOIN releases r ON r.id = f.release_id
        WHERE dl.at > now() - make_interval(days => $1) GROUP BY r.version, r.channel`, [days])).rows;
    const dlByKind = (await db.query(
      `SELECT f.kind, count(dl.id)::int AS n FROM downloads dl JOIN release_files f ON f.id = dl.file_id
        WHERE dl.at > now() - make_interval(days => $1) GROUP BY f.kind`, [days])).rows;
    const portable = byVersion.reduce((s, r) => s + r.portable, 0);
    // Devices below the highest min_version of a live release (must update).
    const live = (await db.query<ReleaseRow>(`SELECT * FROM releases WHERE status = 'published'`)).rows;
    const minV = live.reduce<string | null>((m, r) => (r.min_version && semver.valid(r.min_version) && (!m || semver.gt(r.min_version, m)) ? r.min_version : m), null);
    const mustUpdate = minV ? byVersion.filter((r) => semver.valid(r.version) && semver.lt(r.version, minV)).reduce((s, r) => s + r.n, 0) : 0;
    const latestStable = live.filter((r) => r.channel === 'stable' && semver.valid(r.version)).sort((a, b) => semver.rcompare(a.version, b.version))[0] ?? null;
    const onLatest = latestStable ? byVersion.filter((r) => semver.valid(r.version) && semver.gte(r.version, latestStable.version)).reduce((s, r) => s + r.n, 0) : 0;
    return { days, total, active7, portable, byVersion, downloads, dlByKind, minVersion: minV, mustUpdate,
      latestStable: latestStable ? { version: latestStable.version, rollout: latestStable.rollout } : null, onLatest };
  });

  // Device list (anonymous ids), newest activity first; filter by version.
  app.get('/api/v1/admin/devices', { preHandler: admin }, async (req) => {
    const q = req.query as any;
    const limit = Math.min(500, Math.max(1, Number(q.limit ?? 200)));
    const rows = (await db.query(
      `SELECT id, version, channel, platform, portable, first_seen AS "firstSeen", last_seen AS "lastSeen" FROM devices
        WHERE ($1::text IS NULL OR version = $1) ORDER BY last_seen DESC LIMIT $2`, [validVersion(q.version) ? q.version : null, limit])).rows;
    const total = (await db.query('SELECT count(*)::int AS n FROM devices')).rows[0].n;
    return { total, devices: rows };
  });

  // How many active devices a rollout % of a release would reach (same bucketing as the update check).
  app.get<{ Params: { id: string } }>('/api/v1/admin/releases/:id/reach', { preHandler: admin }, async (req) => {
    const r = await getRelease(req.params.id);
    const chans = r.channel === 'beta' ? ['beta'] : ['stable', 'beta'];
    const devs = (await db.query<{ id: string; version: string }>(
      `SELECT id, version FROM devices WHERE last_seen > now() - interval '30 days' AND platform = $1 AND channel = ANY($2::text[])`, [r.platform, chans])).rows
      .filter((d) => semver.valid(d.version) && semver.lt(d.version, r.version));
    const at = (pct: number) => devs.filter((d) => inRollout({ id: r.id, rollout: pct }, d.id)).length;
    return { eligible: devs.length, reach: { 10: at(10), 30: at(30), 50: at(50), 100: devs.length, current: at(r.rollout) } };
  });

  // ------------------------------------------------------------ admin: users, tokens, audit
  app.get('/api/v1/admin/users', { preHandler: admin }, async () =>
    (await db.query('SELECT id, username, display_name AS "displayName", role, disabled, created_at AS "createdAt", last_login_at AS "lastLoginAt" FROM users ORDER BY created_at')).rows);

  app.post<{ Body: { username: string; password: string; displayName?: string; role?: string } }>('/api/v1/admin/users', {
    preHandler: admin,
    schema: { body: { type: 'object', required: ['username', 'password'], properties: { username: { type: 'string', pattern: '^[a-zA-Z0-9_.-]{3,32}$' }, password: { type: 'string', maxLength: 200 }, displayName: { type: 'string', maxLength: 64 }, role: { type: 'string', enum: ['admin', 'member'] } } } },
  }, async (req) => {
    const b = req.body;
    const weak = weakPassword(b.password);
    if (weak) throw bad(weak, 'weak_password');
    const id = uuid();
    try {
      await db.query('INSERT INTO users(id, username, display_name, password_hash, role) VALUES ($1,$2,$3,$4,$5)', [id, b.username, b.displayName ?? '', await hashPassword(b.password), b.role ?? 'member']);
    } catch (e: any) {
      if (e.code === '23505' || /unique|duplicate/i.test(e.message)) throw new HttpError(409, 'exists', '用户名已存在');
      throw e;
    }
    await audit(db, req.principal, 'user.create', b.username, { role: b.role ?? 'member' }, req.ip);
    return { id, username: b.username, role: b.role ?? 'member' };
  });

  app.patch<{ Params: { id: string }; Body: { disabled?: boolean; role?: string; password?: string } }>('/api/v1/admin/users/:id', {
    preHandler: admin,
    schema: { body: { type: 'object', properties: { disabled: { type: 'boolean' }, role: { type: 'string', enum: ['admin', 'member'] }, password: { type: 'string', maxLength: 200 } } } },
  }, async (req) => {
    if (!UUID.test(req.params.id)) throw notFound('用户不存在');
    const u = (await db.query('SELECT * FROM users WHERE id = $1', [req.params.id])).rows[0];
    if (!u) throw notFound('用户不存在');
    const b = req.body;
    // Never lock everyone out: keep at least one active admin.
    if ((b.disabled || b.role === 'member') && u.role === 'admin') {
      const n = (await db.query(`SELECT count(*)::int AS n FROM users WHERE role = 'admin' AND NOT disabled AND id <> $1`, [u.id])).rows[0].n;
      if (n === 0) throw new HttpError(409, 'last_admin', '至少要保留一个可用的管理员');
    }
    if (b.password !== undefined) { const weak = weakPassword(b.password); if (weak) throw bad(weak, 'weak_password'); }
    await db.tx(async (t) => {
      await t.query('UPDATE users SET disabled = COALESCE($2, disabled), role = COALESCE($3, role), password_hash = COALESCE($4, password_hash), failed_logins = 0, locked_until = NULL WHERE id = $1',
        [u.id, b.disabled ?? null, b.role ?? null, b.password ? await hashPassword(b.password) : null]);
      if (b.disabled || b.password || b.role) await t.query('DELETE FROM sessions WHERE user_id = $1', [u.id]);
    });
    await audit(db, req.principal, 'user.update', u.username, { disabled: b.disabled, role: b.role, password: b.password ? 'reset' : undefined }, req.ip);
    return { ok: true };
  });

  app.get('/api/v1/admin/tokens', { preHandler: admin }, async () =>
    (await db.query('SELECT id, name, scopes, created_at AS "createdAt", last_used AS "lastUsed", revoked_at AS "revokedAt" FROM api_tokens ORDER BY created_at DESC')).rows);

  // The token value is returned once and only its hash is stored.
  app.post<{ Body: { name: string; scopes?: string[] } }>('/api/v1/admin/tokens', {
    preHandler: admin,
    schema: { body: { type: 'object', required: ['name'], properties: { name: { type: 'string', minLength: 1, maxLength: 64 }, scopes: { type: 'array', items: { type: 'string', enum: ['release:publish'] } } } } },
  }, async (req) => {
    const token = newToken('sdt');
    const id = uuid();
    const scopes = req.body.scopes?.length ? req.body.scopes : ['release:publish'];
    await db.query('INSERT INTO api_tokens(id, name, token_hash, scopes, created_by) VALUES ($1,$2,$3,$4,$5)', [id, req.body.name, sha256(token), scopes, req.principal!.kind === 'user' ? req.principal!.id : null]);
    await audit(db, req.principal, 'token.create', req.body.name, { scopes }, req.ip);
    return { id, name: req.body.name, scopes, token };
  });

  app.delete<{ Params: { id: string } }>('/api/v1/admin/tokens/:id', { preHandler: admin }, async (req) => {
    if (!UUID.test(req.params.id)) throw notFound();
    const r = await db.query('UPDATE api_tokens SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL RETURNING name', [req.params.id]);
    if (!r.rowCount) throw notFound('令牌不存在或已吊销');
    await audit(db, req.principal, 'token.revoke', r.rows[0].name, {}, req.ip);
    return { ok: true };
  });

  app.get('/api/v1/admin/audit', { preHandler: admin }, async (req) => {
    const limit = Math.min(500, Math.max(1, Number((req.query as any).limit ?? 100)));
    return (await db.query('SELECT id, at, actor_name AS actor, action, target, detail, ip FROM audit_log ORDER BY id DESC LIMIT $1', [limit])).rows;
  });

  // Teams (teams.ts). Every route needs a signed-in account; publish tokens are refused inside.
  // The admin team routes also accept team admins (ordinary accounts), so they don't use the
  // 'admin' scope check above; teams.ts decides per team.
  const TEAM_PATHS = ['/api/v1/teams', '/api/v1/admin/teams', '/api/v1/admin/accounts'];
  app.addHook('onRequest', async (req) => {
    if (!TEAM_PATHS.some((p) => req.url === p || req.url.startsWith(`${p}/`) || req.url.startsWith(`${p}?`))) return;
    req.principal = await authenticate(db, req.headers.authorization);
  });
  registerTeams(app, {
    db,
    box,
    requireUser: (req) => {
      if (!req.principal) throw new HttpError(401, 'unauthorized', '请先登录');
      return req.principal;
    },
  });

  // 工具包 (packages.ts): signed-in clients download; admins / pkg:publish tokens manage.
  registerPackages(app, { db, storage, baseUrl });

  registerAdminUi(app);
  return app;
}

