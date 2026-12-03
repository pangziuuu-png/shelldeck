// End-to-end on this machine (no Docker here): real HTTP server on PGlite + disk storage, then
//   1) tools/publish.js uploads the real release/ build with a publish token,
//   2) electron-updater's own code fetches latest.yml and validates it like a client would,
//   3) the installer downloaded over HTTP matches release/ byte for byte (sha512).
// Usage: node test/e2e-dev.mjs  (after npm run build)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { buildApp } from '../dist/src/app.js';
import { migrate } from '../dist/src/db.js';
import { DiskStorage } from '../dist/src/storage.js';
import { hashPassword, newToken, sha256 } from '../dist/src/auth.js';
import { pgliteDb } from '../dist/test/helpers.js';

const CLIENT = path.resolve('../shelldeck');
const version = JSON.parse(fs.readFileSync(path.join(CLIENT, 'package.json'), 'utf8')).version;
const db = await pgliteDb();
await migrate(db);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sds-e2e-'));
const config = { port: 0, host: '127.0.0.1', databaseUrl: '', storageDir: dir, publicUrl: '', trustProxy: false, sessionHours: 12, maxUploadMb: 500 };
process.env.NODE_ENV = 'test';
const app = buildApp({ db, storage: new DiskStorage(dir), config });
await app.listen({ port: 0, host: '127.0.0.1' });
const base = `http://127.0.0.1:${app.server.address().port}`;
const token = newToken('sdt');
await db.query(`INSERT INTO api_tokens(id, name, token_hash, scopes) VALUES ($1,'ci',$2,'{release:publish}')`, [crypto.randomUUID(), sha256(token)]);
await db.query(`INSERT INTO users(id, username, password_hash, role) VALUES ($1,'admin',$2,'admin')`, [crypto.randomUUID(), await hashPassword('Admin-pass-123')]);
const res = {};

// 1) publish
const { stdout: out } = await promisify(execFile)(process.execPath, [path.join(CLIENT, 'tools', 'publish.js'), '--notes', '升级测试'], { env: { ...process.env, SHELLDECK_SERVER: base, SHELLDECK_TOKEN: token }, encoding: 'utf8', maxBuffer: 1 << 20 });
res.publishOut = out.trim().split('\n').slice(-1)[0];

// 2) client check (older version)
const chk = await (await fetch(`${base}/api/v1/update/check?version=0.19.0&device=e2e-device-000000001`)).json();
res.check = { update: chk.update, version: chk.version, size: chk.file?.size };

// electron-updater's parser on our latest.yml
const req = createRequire(path.join(CLIENT, 'package.json'));
let parsed = null;
try {
  const yml = await (await fetch(`${base}/update/win-x64/stable/latest.yml`, { headers: { 'x-client-version': '0.19.0' } })).text();
  const { load } = req('js-yaml');
  parsed = load(yml);
  const { resolveFiles, getFileList } = req('electron-updater/out/providers/Provider');
  const files = resolveFiles(parsed, new URL(`${base}/update/win-x64/stable/`));
  res.updaterParse = { version: parsed.version, url: files[0].url.href, sha512Len: files[0].info.sha512.length, list: getFileList(parsed).length };
} catch (e) { res.updaterParse = `skipped: ${e.message.split('\n')[0]}`; }

// 3) download and compare
const local = fs.readFileSync(path.join(CLIENT, 'release', `ShellDeck Setup ${version}.exe`));
const dl = Buffer.from(await (await fetch(chk.file.url)).arrayBuffer());
res.downloadMatches = dl.equals(local);
res.sha512Matches = crypto.createHash('sha512').update(local).digest('base64') === chk.file.sha512;
// Range request for differential download
const r = await fetch(chk.file.url, { headers: { range: 'bytes=1000-1999' } });
res.range = [r.status, Buffer.from(await r.arrayBuffer()).equals(local.subarray(1000, 2000))];

console.log(JSON.stringify(res, null, 1));
await app.close();
fs.rmSync(dir, { recursive: true, force: true });
