#!/usr/bin/env node
/**
 * Upload the current build to the ShellDeck server and publish it.
 *
 *   set SHELLDECK_SERVER=https://192.168.1.20
 *   set SHELLDECK_TOKEN=sdt_...            (from: node dist/src/cli.js create-token ci)
 *   node tools/publish.js [--channel beta] [--rollout 20] [--min-version 0.21.0] [--notes-file notes.md] [--draft]
 *
 * Reads the version from package.json and the files from release/. Every upload is checked end to end
 * with sha512. --draft uploads without publishing (publish later in the admin page).
 * Self-signed intranet certificate: set SHELLDECK_CA=path\to\server.pem (preferred) or SHELLDECK_INSECURE=1.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const https = require('https');
const http = require('http');

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const flag = (k) => args.includes(`--${k}`);

const root = path.join(__dirname, '..');
// SHELLDECK_VERSION / SHELLDECK_RELEASE_SRC override the defaults (package.json version, release/), e.g. for tests.
const version = process.env.SHELLDECK_VERSION || JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const server = (process.env.SHELLDECK_SERVER || '').replace(/\/+$/, '');
const token = process.env.SHELLDECK_TOKEN || '';
if (!server || !token) { console.error('需要环境变量 SHELLDECK_SERVER 和 SHELLDECK_TOKEN'); process.exit(2); }
const channel = opt('channel', 'stable');
const rollout = Number(opt('rollout', '100'));
const minVersion = opt('min-version', null);
const notesFile = opt('notes-file', null);
const notes = notesFile ? fs.readFileSync(notesFile, 'utf8') : (opt('notes', '') || '');

const rel = process.env.SHELLDECK_RELEASE_SRC || path.join(root, 'release');
const files = [
  { kind: 'nsis', name: `ShellDeck Setup ${version}.exe` },
  { kind: 'blockmap', name: `ShellDeck Setup ${version}.exe.blockmap` },
  { kind: 'portable', name: `ShellDeck-${version}-portable.exe` },
].filter((f) => fs.existsSync(path.join(rel, f.name)));
if (!files.some((f) => f.kind === 'nsis')) { console.error(`release/ 里没有 ShellDeck Setup ${version}.exe，先 npm run dist`); process.exit(2); }

const u = new URL(server);
const lib = u.protocol === 'https:' ? https : http;
const agent = u.protocol === 'https:' ? new https.Agent({
  ca: process.env.SHELLDECK_CA ? fs.readFileSync(process.env.SHELLDECK_CA) : undefined,
  rejectUnauthorized: process.env.SHELLDECK_INSECURE !== '1',
}) : undefined;

function request(method, p, { json, file, size } = {}) {
  return new Promise((resolve, reject) => {
    const headers = { authorization: `Bearer ${token}` };
    if (json !== undefined) headers['content-type'] = 'application/json';
    if (file) { headers['content-type'] = 'application/octet-stream'; headers['content-length'] = size; }
    const req = lib.request(new URL(p, server), { method, headers, agent }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d) => (body += d));
      res.on('end', () => {
        let data = null; try { data = JSON.parse(body); } catch { /* not json */ }
        if (res.statusCode >= 400) reject(new Error(`${res.statusCode} ${data?.error?.message ?? body.slice(0, 200)}`));
        else resolve(data);
      });
    });
    req.on('error', reject);
    if (json !== undefined) req.end(JSON.stringify(json));
    else if (file) {
      let sent = 0, last = 0;
      const rs = fs.createReadStream(file);
      rs.on('data', (c) => { sent += c.length; const pct = Math.floor((sent / size) * 100); if (pct >= last + 10) { last = pct; process.stdout.write(` ${pct}%`); } });
      rs.pipe(req);
    } else req.end();
  });
}

const sha512 = (f) => new Promise((resolve, reject) => {
  const h = crypto.createHash('sha512');
  fs.createReadStream(f).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('base64'))).on('error', reject);
});

(async () => {
  console.log(`发布 ShellDeck ${version} -> ${server}（${channel}${flag('draft') ? '，只建草稿' : `，灰度 ${rollout}%`}${minVersion ? `，低于 ${minVersion} 强制升级` : ''}）`);
  const r = await request('POST', '/api/v1/admin/releases', { json: { version, channel, notes, minVersion } });
  for (const f of files) {
    const p = path.join(rel, f.name);
    const size = fs.statSync(p).size;
    const sum = await sha512(p);
    process.stdout.write(`上传 ${f.name}（${(size / 1048576).toFixed(1)} MB）`);
    await request('PUT', `/api/v1/admin/releases/${r.id}/files?kind=${f.kind}&name=${encodeURIComponent(f.name)}&sha512=${encodeURIComponent(sum)}`, { file: p, size });
    console.log(' ✓');
  }
  if (flag('draft')) { console.log('已建草稿，到管理后台确认后发布'); return; }
  await request('POST', `/api/v1/admin/releases/${r.id}/publish`, { json: { rollout } });
  console.log(`✓ ${version} 已发布`);
})().catch((e) => { console.error(`\n失败：${e.message}`); process.exit(1); });
