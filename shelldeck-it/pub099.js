// Publish release/ to the deployed server: reads the token over SSH (never stored locally), runs
// tools/publish.js with the pinned cert, then checks the result like a client would.
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const https = require('https');
const { execFileSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const R = path.join(__dirname, 'rsh.js');
const CA = path.join(ROOT, 'shelldeck-server', '.local', 'server.pem');
const BASE = 'https://172.16.28.99:8443';
const env = { ...process.env, MSYS_NO_PATHCONV: '1' };
const token = execFileSync(process.execPath, [R, 'exec', 'sed -n "s/^publish token: //p" /root/shelldeck-credentials.txt'], { env, encoding: 'utf8' }).trim();
if (!/^sdt_/.test(token)) throw new Error('no token');
const notes = path.join(__dirname, 'notes022.md');
const out = execFileSync(process.execPath, [path.join(ROOT, 'shelldeck', 'tools', 'publish.js'), '--notes-file', notes], {
  cwd: path.join(ROOT, 'shelldeck'), env: { ...env, SHELLDECK_SERVER: BASE, SHELLDECK_TOKEN: token, SHELLDECK_CA: CA }, encoding: 'utf8',
});
console.log(out.trim());
const agent = new https.Agent({ ca: fs.readFileSync(CA) });
const get = (u, headers = {}) => new Promise((res, rej) => https.get(new URL(u, BASE), { agent, headers }, (r) => { const ch = []; r.on('data', (d) => ch.push(d)); r.on('end', () => res({ status: r.statusCode, headers: r.headers, body: Buffer.concat(ch) })); }).on('error', rej));
(async () => {
  const chk = JSON.parse((await get('/api/v1/update/check?version=0.23.0&device=verify-device-0000001')).body);
  console.log('check:', JSON.stringify({ update: chk.update, version: chk.version, mandatory: chk.mandatory, url: chk.file?.url, size: chk.file?.size }));
  const yml = (await get('/update/win-x64/stable/latest.yml', { 'x-client-version': '0.19.3' })).body.toString();
  console.log('latest.yml version line:', yml.split('\n')[0]);
  const local = fs.readFileSync(path.join(ROOT, 'shelldeck', 'release', `ShellDeck Setup ${chk.version}.exe`));
  const t0 = Date.now();
  const dl = await get(new URL(chk.file.url).pathname);
  const secs = (Date.now() - t0) / 1000;
  console.log('download:', dl.status, dl.body.length, 'bytes in', secs.toFixed(1), 's, identical =', dl.body.equals(local), ', sha512 ok =', crypto.createHash('sha512').update(dl.body).digest('base64') === chk.file.sha512);
  const r = await get(new URL(chk.file.url).pathname, { range: 'bytes=0-1023' });
  console.log('range:', r.status, r.headers['content-range']);
  const up = JSON.parse((await get('/api/v1/update/check?version=0.20.0&device=verify-device-0000001')).body);
  console.log('0.20.0 client up to date:', up.update === false);

})().catch((e) => { console.error(e); process.exit(1); });
