// Local server for the teams UI test: PGlite, a real master key, seeded teams / members / projects.
// Prints "READY <url>" when listening. Passwords are seeded through the client API, so the server
// encrypts them exactly as in production.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { buildApp } from '../dist/src/app.js';
import { migrate } from '../dist/src/db.js';
import { DiskStorage } from '../dist/src/storage.js';
import { hashPassword } from '../dist/src/auth.js';
import { SecretBox } from '../dist/src/secretbox.js';
import { pgliteDb } from '../dist/test/helpers.js';

process.env.NODE_ENV = 'test';
const db = await pgliteDb(); await migrate(db);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sds-uit-'));
const noKey = process.argv.includes('--no-key');
const box = new SecretBox(noKey ? null : crypto.randomBytes(32));
const srv = buildApp({ db, box, storage: new DiskStorage(dir), config: { port: 0, host: '127.0.0.1', databaseUrl: '', storageDir: dir, publicUrl: '', trustProxy: false, sessionHours: 12, maxUploadMb: 50 } });
await srv.listen({ port: 0, host: '127.0.0.1' });
const base = `http://127.0.0.1:${srv.server.address().port}`;
await db.query(`INSERT INTO users(id, username, password_hash, role) VALUES ($1,'admin',$2,'admin')`, [crypto.randomUUID(), await hashPassword('Admin-pass-123')]);
const call = async (m, p, body, t) => {
  const r = await srv.inject({ method: m, url: p, headers: t ? { authorization: `Bearer ${t}` } : {}, payload: body });
  if (r.statusCode >= 400) throw new Error(`${m} ${p} -> ${r.statusCode} ${r.body}`);
  return r.json();
};
const A = (await call('POST', '/api/v1/auth/login', { username: 'admin', password: 'Admin-pass-123' })).token;
const people = [['zhangwei', '张伟'], ['lina', '李娜'], ['wangqiang', '王强'], ['zhaomin', '赵敏'], ['chenchen', '陈晨'], ['zhoujie', '周杰'], ['liuyang', '刘洋']];
const id = {}, tok = {};
for (const [u, dn] of people) {
  id[u] = (await call('POST', '/api/v1/admin/users', { username: u, displayName: dn, password: `${u}-Pass-123` }, A)).id;
  tok[u] = (await call('POST', '/api/v1/auth/login', { username: u, password: `${u}-Pass-123` })).token;
}
const t1 = (await call('POST', '/api/v1/admin/teams', { name: '交付一部' }, A)).id;
const t2 = (await call('POST', '/api/v1/admin/teams', { name: '运维二组' }, A)).id;
const add = (t, u, role, extra = {}) => call('POST', `/api/v1/admin/teams/${t}/members`, { userId: id[u], role, ...extra }, A);
await add(t1, 'zhangwei', 'admin');
await add(t1, 'lina', 'editor', { canUpload: true, canExport: true });
await add(t1, 'wangqiang', 'editor', { canExport: true });
await add(t1, 'zhaomin', 'viewer');
await add(t1, 'chenchen', 'viewer', { canExport: true });
await add(t2, 'liuyang', 'admin');
await add(t2, 'wangqiang', 'viewer');

const proj = (name, n) => {
  const items = [{ kind: 'meta', key: 'project', data: { name } }, { kind: 'env', key: 'e-prod', data: { name: '生产', kind: 'prod' } }];
  for (let i = 0; i < n; i++) {
    items.push({ kind: 'conn', key: `c${i}`, data: { name: `app-${i}`, type: 'ssh', host: `10.8.1.${20 + i}`, port: 22, envKey: 'e-prod', envKind: 'prod' } });
    items.push({ kind: 'secret', key: `conn:c${i}:password`, data: `Pw-${name}-${i}` });
  }
  return items;
};
const share = (t, who, code, name, n) => call('POST', `/api/v1/teams/${t}/projects`, { code, name, items: proj(name, n) }, tok[who]);
if (!noKey) {
  const p1 = (await share(t1, 'zhangwei', 'YF-ZHYQ-2026-018', '某市智慧园区', 14)).id;
  const p2 = (await share(t1, 'lina', 'XLGC-2026', '某区雪亮工程运维', 31)).id;
  const p3 = (await share(t1, 'zhangwei', 'LITEAISS', 'liteaiss', 6)).id;
  await share(t1, 'zhangwei', 'OLD-2025', '老项目（已结项）', 3).then((r) => call('PATCH', `/api/v1/admin/teams/${t1}/projects/${r.id}`, { archived: true }, A));
  await share(t2, 'liuyang', 'YW-JC-01', '机房巡检', 8);
  // Activity: downloads, a sync, an export, a permission change.
  await call('GET', `/api/v1/teams/${t1}/projects/${p1}`, null, tok.zhaomin);
  await call('GET', `/api/v1/teams/${t1}/projects/${p2}`, null, tok.wangqiang);
  await call('GET', `/api/v1/teams/${t1}/projects/${p3}`, null, tok.chenchen);
  await call('POST', `/api/v1/teams/${t1}/projects/${p3}/export`, { secrets: 6 }, tok.chenchen);
  const items = proj('某区雪亮工程运维', 31).map((i) => (i.key === 'c3' ? { ...i, data: { ...i.data, port: 2222 }, dirty: true } : i));
  await call('POST', `/api/v1/teams/${t1}/projects/${p2}/commit`, { base: 1, items, prodConfirmed: true }, tok.lina);
  await call('PATCH', `/api/v1/admin/teams/${t1}/members/${id.wangqiang}`, { canExport: false }, A);
  await call('PATCH', `/api/v1/admin/teams/${t1}/members/${id.wangqiang}`, { canExport: true }, A);
}
console.log(`READY ${base} ${t1} ${id.zhoujie}`);
