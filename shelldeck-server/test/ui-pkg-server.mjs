// Local server for the 工具包 UI test: PGlite, an admin, a team, a few packages. Prints "READY <url>".
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { buildApp } from '../dist/src/app.js';
import { migrate } from '../dist/src/db.js';
import { DiskStorage } from '../dist/src/storage.js';
import { hashPassword } from '../dist/src/auth.js';
import { pgliteDb } from '../dist/test/helpers.js';

process.env.NODE_ENV = 'test';
const db = await pgliteDb(); await migrate(db);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sds-uipkg-'));
const srv = buildApp({ db, storage: new DiskStorage(dir), config: { port: 0, host: '127.0.0.1', databaseUrl: '', storageDir: dir, publicUrl: '', trustProxy: false, sessionHours: 12, maxUploadMb: 50 } });
await srv.listen({ port: 0, host: '127.0.0.1' });
const base = `http://127.0.0.1:${srv.server.address().port}`;
await db.query(`INSERT INTO users(id, username, password_hash, role) VALUES ($1,'admin',$2,'admin')`, [crypto.randomUUID(), await hashPassword('Admin-pass-123')]);
const team = crypto.randomUUID();
await db.query(`INSERT INTO teams(id, name) VALUES ($1,'交付一组'),($2,'交付二组')`, [team, crypto.randomUUID()]);
const call = async (m, p, body, t, raw) => {
  const r = await srv.inject({ method: m, url: p, headers: { ...(t ? { authorization: `Bearer ${t}` } : {}), ...(raw ? { 'content-type': 'application/octet-stream' } : {}) }, payload: body });
  if (r.statusCode >= 400) throw new Error(`${m} ${p}: ${r.body}`);
  return r.json();
};
const T = (await call('POST', '/api/v1/auth/login', { username: 'admin', password: 'Admin-pass-123' })).token;
const mkPkg = async (fields, versions = []) => {
  const p = await call('POST', '/api/v1/admin/packages', fields, T);
  for (const [ver, bytes, done = true] of versions) {
    const v = await call('POST', `/api/v1/admin/packages/${p.id}/versions`, { version: ver, fileName: `${fields.name.replace(/\W+/g, '-')}-${ver}.bin`, size: bytes.length }, T);
    await call('PUT', `/api/v1/admin/package-versions/${v.id}/chunk?offset=0`, done ? bytes : bytes.subarray(0, Math.floor(bytes.length / 2)), T, true);
    if (done) await call('POST', `/api/v1/admin/package-versions/${v.id}/finish`, {}, T);
  }
  return p;
};
const w = await mkPkg({ name: 'Wireshark', category: 'pc', archs: ['win'], description: '抓包分析，打开 tcpdump 导出的 .pcap' }, [['4.4.2', crypto.randomBytes(40000)]]);
await mkPkg({ name: 'Notepad++', category: 'pc', archs: ['win'], description: '看日志、改配置' }, [['8.6.9', crypto.randomBytes(9000)], ['8.7.4', crypto.randomBytes(9500)]]);
await mkPkg({ name: 'openEuler 24.03 常用离线 RPM', category: 'server', archs: ['x86_64', 'aarch64'], description: 'python3、socat、nc、tcpdump', postCmd: 'cd {dir} && tar -xzf {file}' }, [['2026.11', crypto.randomBytes(60000)]]);
await mkPkg({ name: 'AISS 2.3.0 安装包', category: 'server', archs: ['aarch64'], description: 'dpaas-k3s-deploy 完整包', teamIds: [team] }, [['2.3.0', crypto.randomBytes(80000), false]]);
await mkPkg({ name: 'Docker CE 离线包', category: 'link', url: 'https://download.docker.com/linux/static/stable/', description: '官方静态二进制下载页' });
const dl = (await call('GET', '/api/v1/packages', null, T)).packages.find((p) => p.name === 'Wireshark');
for (let i = 0; i < 3; i++) await srv.inject({ url: `/api/v1/packages/${dl.version.id}/file/${encodeURIComponent(dl.version.fileName)}`, headers: { authorization: `Bearer ${T}`, 'x-device-id': `dev-${i}` } });
void w;
console.log(`READY ${base}`);
