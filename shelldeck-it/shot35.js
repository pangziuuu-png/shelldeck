// Screenshots of the live deployment on 172.16.28.99 (no admin web UI yet, so: real API responses + container status).
// Electron loads the real URLs; the self-signed cert is accepted only if it matches the pinned server.pem.
const { app, BrowserWindow, session } = require('electron');
const fs = require('fs'), path = require('path'), https = require('https'), crypto = require('crypto');
const { execFileSync } = require('child_process');
app.disableHardwareAcceleration();
const CA = path.join(__dirname, '..', 'shelldeck-server', '.local', 'server.pem');
const BASE = 'https://172.16.28.99:8443';
const out = path.join(__dirname, 'shots35'); fs.mkdirSync(out, { recursive: true });
const pinned = new crypto.X509Certificate(fs.readFileSync(CA)).fingerprint256;
const agent = new https.Agent({ ca: fs.readFileSync(CA) });
const req = (method, p, body, headers = {}) => new Promise((res, rej) => {
  const r = https.request(new URL(p, BASE), { method, agent, headers: { ...headers, ...(body ? { 'content-type': 'application/json' } : {}) } }, (s) => { let b = ''; s.on('data', (d) => (b += d)); s.on('end', () => res({ status: s.statusCode, body: b })); });
  r.on('error', rej); r.end(body ? JSON.stringify(body) : undefined);
});
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
const page = (title, sub, blocks) => `<!doctype html><meta charset="utf-8"><style>
body{margin:0;background:#0f1115;color:#c9d1d9;font:13px "Microsoft YaHei",sans-serif;padding:22px 26px}
h1{font-size:17px;color:#fff;margin:0 0 4px}.sub{color:#6b7684;margin-bottom:16px;font-size:12px}
.b{background:#14181e;border:1px solid #232a34;border-radius:8px;margin-bottom:14px;overflow:hidden}
.h{display:flex;gap:10px;align-items:center;padding:8px 12px;background:#12151b;border-bottom:1px solid #232a34;font-size:12.5px}
.m{font:600 11px Consolas;padding:1px 6px;border-radius:4px;background:#1a2a22;color:#4cc38a}.m.post{background:#2f2320;color:#f0a070}
.u{font-family:Consolas;color:#9fb6cc}.s{margin-left:auto;font:600 12px Consolas;color:#4cc38a}.s.w{color:#e0a84a}
pre{margin:0;padding:10px 14px;font:12px/1.6 Consolas,"Microsoft YaHei";white-space:pre-wrap;word-break:break-all;color:#c9d1d9}
.k{color:#9fb6cc}.str{color:#7fd3a6}.n{color:#e0a84a}</style>
<h1>${esc(title)}</h1><div class="sub">${esc(sub)}</div>${blocks.map((b) => `<div class="b"><div class="h"><span class="m ${b.m === 'POST' ? 'post' : ''}">${b.m}</span><span class="u">${esc(b.u)}</span>${b.note ? `<span style="color:#6b7684">${esc(b.note)}</span>` : ''}<span class="s ${b.st >= 300 ? 'w' : ''}">${b.st}</span></div><pre>${b.html ?? esc(b.body)}</pre></div>`).join('')}`;
const pretty = (t) => { try { return esc(JSON.stringify(JSON.parse(t), null, 2)).replace(/("[^"]*")(\s*:)/g, '<span class="k">$1</span>$2').replace(/: ("[^"]*")/g, ': <span class="str">$1</span>').replace(/: (-?\d[\d.]*|true|false|null)/g, ': <span class="n">$1</span>'); } catch { return esc(t); } };
app.whenReady().then(async () => {
  session.defaultSession.setCertificateVerifyProc((r, cb) => cb(r.hostname === '172.16.28.99' && r.certificate.fingerprint === `sha256/${Buffer.from(pinned.replace(/:/g, ''), 'hex').toString('base64')}` ? 0 : -2));
  const win = new BrowserWindow({ width: 1200, height: 900, show: true });
  const shot = async (name) => { await new Promise((r) => setTimeout(r, 400)); fs.writeFileSync(path.join(out, name + '.png'), (await win.webContents.capturePage()).toPNG()); };
  // 1) Real URL in the browser engine (healthz) + update check as a client.
  const health = await req('GET', '/healthz');
  const chk = await req('GET', '/api/v1/update/check?version=0.19.3&device=screenshot-device-0001');
  const chkNew = await req('GET', '/api/v1/update/check?version=0.20.0&device=screenshot-device-0001');
  const yml = await req('GET', '/update/win-x64/stable/latest.yml', null, { 'x-client-version': '0.19.3' });
  fs.writeFileSync(path.join(out, 'p1.html'), page('ShellDeck 服务端 · 客户端视角', `${BASE}（2026-11-25 实时请求，证书按 server.pem 指纹校验）`, [
    { m: 'GET', u: '/healthz', st: health.status, html: pretty(health.body) },
    { m: 'GET', u: '/api/v1/update/check?version=0.19.3', note: '旧版本客户端', st: chk.status, html: pretty(chk.body) },
    { m: 'GET', u: '/api/v1/update/check?version=0.20.0', note: '已是最新', st: chkNew.status, html: pretty(chkNew.body) },
  ]));
  await win.loadFile(path.join(out, 'p1.html')); await shot('01-client-check');
  // 2) Admin side: login, release list, stats, audit.
  const pw = execFileSync('node', [path.join(__dirname, 'rsh.js'), 'exec', 'sed -n "s/^admin password: //p" /root/shelldeck-credentials.txt'], { env: { ...process.env, MSYS_NO_PATHCONV: '1' }, encoding: 'utf8' }).trim();
  const login = await req('POST', '/api/v1/auth/login', { username: 'admin', password: pw });
  const tok = JSON.parse(login.body).token;
  const H = { authorization: `Bearer ${tok}` };
  const rel = await req('GET', '/api/v1/admin/releases', null, H);
  const stats = await req('GET', '/api/v1/admin/stats', null, H);
  const aud = await req('GET', '/api/v1/admin/audit?limit=8', null, H);
  const loginShown = JSON.stringify({ ...JSON.parse(login.body), token: `${tok.slice(0, 8)}…（已打码）` });
  fs.writeFileSync(path.join(out, 'p2.html'), page('ShellDeck 服务端 · 管理接口', '管理网页还没做，这里是管理员登录后接口的真实返回', [
    { m: 'POST', u: '/api/v1/auth/login', st: login.status, html: pretty(loginShown) },
    { m: 'GET', u: '/api/v1/admin/releases', note: '已发布的版本', st: rel.status, html: pretty(rel.body) },
  ]));
  await win.loadFile(path.join(out, 'p2.html')); await shot('02-admin-releases');
  fs.writeFileSync(path.join(out, 'p3.html'), page('ShellDeck 服务端 · 统计和审计日志', '设备只记录匿名 ID；审计日志记录所有管理操作', [
    { m: 'GET', u: '/api/v1/admin/stats', st: stats.status, html: pretty(stats.body) },
    { m: 'GET', u: '/api/v1/admin/audit?limit=8', st: aud.status, html: pretty(JSON.stringify(JSON.parse(aud.body).map(({ at, actor, action, target, ip }) => ({ at, actor, action, target, ip })))) },
  ]));
  await win.loadFile(path.join(out, 'p3.html')); await shot('03-stats-audit');
  await req('POST', '/api/v1/auth/logout', null, H);
  // 3) Container status on the server + the electron-updater feed.
  const ps = execFileSync('node', [path.join(__dirname, 'rsh.js'), 'exec', 'cd /opt/shelldeck-server/deploy && docker compose -p shelldeck ps --format "table {{.Name}}\\t{{.Image}}\\t{{.Status}}\\t{{.Ports}}" && echo && firewall-cmd --list-ports'], { env: { ...process.env, MSYS_NO_PATHCONV: '1' }, encoding: 'utf8' });
  fs.writeFileSync(path.join(out, 'p4.html'), page('ShellDeck 服务端 · 服务器状态', '172.16.28.99 /opt/shelldeck-server', [
    { m: 'SSH', u: 'docker compose -p shelldeck ps ; firewall-cmd --list-ports', st: 'OK', body: ps },
    { m: 'GET', u: '/update/win-x64/stable/latest.yml', note: 'electron-updater 更新源', st: yml.status, body: yml.body },
  ]));
  await win.loadFile(path.join(out, 'p4.html')); await shot('04-server-status');
  // 4) The real URL opened directly (proves TLS + routing in the browser engine).
  await win.loadURL(`${BASE}/api/v1/update/check?version=0.19.3`); await shot('05-browser-url');
  console.log('DONE');
  app.quit();
});
