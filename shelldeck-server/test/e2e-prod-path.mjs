// Production code path without Docker: PGlite exposed as a Postgres server on a TCP port, then the real
// dist/src/cli.js (create-admin, create-token) and dist/src/index.js run against it through node-postgres,
// exactly as in the container. Checks: migrations on boot, CLI admin login, token publish, restart keeps data.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';

const pg = await PGlite.create();
const sock = new PGLiteSocketServer({ db: pg, port: 0, host: '127.0.0.1' });
await sock.start();
const dbPort = sock.server?.address?.().port ?? sock.port;
const env = { ...process.env, DATABASE_URL: `postgres://postgres@127.0.0.1:${dbPort}/postgres`, STORAGE_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'sds-p-')), PORT: '0', HOST: '127.0.0.1', PUBLIC_URL: '', TRUST_PROXY: 'false' };
const run = promisify(execFile);
const res = {};

res.createAdmin = (await run(process.execPath, ['dist/src/cli.js', 'create-admin', 'admin'], { env: { ...env, ADMIN_PASSWORD: 'Admin-pass-123' } })).stdout.trim();
res.weakRefused = await run(process.execPath, ['dist/src/cli.js', 'create-admin', 'admin2'], { env: { ...env, ADMIN_PASSWORD: '123' } }).then(() => 'accepted?!', (e) => e.stderr.trim());
const tokOut = (await run(process.execPath, ['dist/src/cli.js', 'create-token', 'ci'], { env })).stdout.trim().split('\n');
const token = tokOut[tokOut.length - 1];
res.token = /^sdt_/.test(token);

async function startServer() {
  const p = spawn(process.execPath, ['dist/src/index.js'], { env: { ...env, PORT: '18731' } });
  let log = '';
  p.stdout.on('data', (d) => (log += d)); p.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 50; i++) { await new Promise((r) => setTimeout(r, 200)); if (log.includes('Server listening')) return { p, log: () => log }; }
  throw new Error(`server did not start:\n${log}`);
}
let s = await startServer();
const base = 'http://127.0.0.1:18731';
res.health = await (await fetch(`${base}/healthz`)).json();
const login = await (await fetch(`${base}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'Admin-pass-123' }) })).json();
res.login = !!login.token;
// Publish via the API with the CLI-made token.
const h = { authorization: `Bearer ${token}` };
const c = await (await fetch(`${base}/api/v1/admin/releases`, { method: 'POST', headers: { ...h, 'content-type': 'application/json' }, body: JSON.stringify({ version: '9.0.0', notes: 'x' }) })).json();
await fetch(`${base}/api/v1/admin/releases/${c.id}/files?kind=nsis&name=ShellDeck%20Setup%209.0.0.exe`, { method: 'PUT', headers: { ...h, 'content-type': 'application/octet-stream' }, body: Buffer.from('installer bytes') });
const pub = await fetch(`${base}/api/v1/admin/releases/${c.id}/publish`, { method: 'POST', headers: { ...h, 'content-type': 'application/json' }, body: '{}' });
res.publish = pub.status;
// Logs must not contain the token or password.
res.logClean = !s.log().includes(token) && !s.log().includes('Admin-pass-123');
// Restart: data survives, migrations not re-applied.
s.p.kill(); await new Promise((r) => s.p.once('exit', r));
s = await startServer();
res.reappliedMigrations = s.log().includes('migrations applied');
res.afterRestart = (await (await fetch(`${base}/api/v1/update/check?version=8.0.0`)).json()).version;
s.p.kill();
console.log(JSON.stringify(res, null, 1));
await sock.stop(); await pg.close();
process.exit(0);
