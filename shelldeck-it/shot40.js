// v0.23 team UI in the real renderer against the real main-process TeamClient and a local throwaway server:
// login, create team, share project (tree shows 团队项目), invite dialog, member list, sync dialog with a
// conflict (secret value hidden), production confirmation, team log.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const { spawn } = require('child_process');
app.disableHardwareAcceleration();
const ROOT = path.join(__dirname, '..');
const D = path.join(ROOT, 'shelldeck', 'dist', 'main');
const APP = path.join(ROOT, 'shelldeck', 'dist');
const E2E = path.join(os.tmpdir(), 'sd-e2e');
const PORT = 18952;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  const seed = spawn('node', [path.join(__dirname, 'team-server.mjs'), String(PORT), path.join(E2E, 'cert.pem'), path.join(E2E, 'key.pem')], { cwd: __dirname });
  await new Promise((r, j) => { let b = ''; seed.stdout.on('data', (d) => { b += d; if (/READY/.test(b)) r(); }); seed.stderr.on('data', (d) => process.stderr.write(d)); seed.on('exit', (c) => j(new Error('exit ' + c))); });
  const https = require('https');
  const agent = new https.Agent({ ca: fs.readFileSync(path.join(E2E, 'cert.pem')) });
  const api = (method, p, body, token) => new Promise((resolve, reject) => {
    const r = https.request({ host: '127.0.0.1', port: PORT, path: p, method, agent, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) } }, (s) => { let b = ''; s.on('data', (d) => (b += d)); s.on('end', () => resolve(b ? JSON.parse(b) : null)); });
    r.on('error', reject); r.end(body ? JSON.stringify(body) : undefined);
  });
  const adminTok = (await api('POST', '/api/v1/auth/login', { username: 'admin', password: 'Admin-pass-123' })).token;
  for (const [u, n] of [['zhangsan', '张三'], ['lisi', '李四'], ['wangwu', '王五']]) await api('POST', '/api/v1/admin/users', { username: u, password: `${u}-Pass-1234`, displayName: n }, adminTok);

  const { Store } = require(path.join(D, 'store'));
  const { Api } = require(path.join(D, 'api'));
  const { TeamClient } = require(path.join(D, 'team'));
  const { Updater } = require(path.join(D, 'updater'));
  const resDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-s40-res-'));
  fs.mkdirSync(path.join(resDir, 'update'));
  fs.copyFileSync(path.join(E2E, 'cert.pem'), path.join(resDir, 'update', 'server.pem'));
  fs.writeFileSync(path.join(resDir, 'update', 'update.json'), JSON.stringify({ server: `https://127.0.0.1:${PORT}`, certFile: 'server.pem' }));
  Object.defineProperty(process, 'resourcesPath', { value: resDir });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-s40-'));
  const s = new Store(dir); s.unlock('demo-master');
  const a = new Api(s, (ch, ...x) => win && !win.isDestroyed() && win.webContents.send(ch, ...x));
  a.saveProject({ name: '某市智慧园区', code: 'YF-ZHYQ-2026-018', note: '甲方：城投' });
  a.saveProject({ name: 'liteaiss', code: 'LITEAISS' });
  const p0 = s.data.projects[0];
  const env = (k) => s.data.envs.find((e) => e.projectId === p0.id && e.kind === k);
  const base = (envId, name, extra = {}) => ({ id: '', envId, name, type: 'ssh', host: '10.0.0.1', port: 22, username: 'root', jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0, ...extra });
  a.saveConnection(base(env('prod').id, 'app-01', { host: '10.8.1.21' }), 'app-pw');
  a.saveConnection(base(env('prod').id, 'db-master', { type: 'mysql', host: '10.8.1.30', port: 3306 }), 'db-pw');
  a.saveConnection(base(env('test').id, 'test-app', { host: '10.8.2.21' }), 'test-pw');
  s.save(); s.lock();
  const up = new Updater(dir, () => {}, false);
  const team = new TeamClient(s, up);
  let win;
  for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) ipcMain.handle('api:' + m, async (_e, ...x) => { try { return { ok: true, value: await a[m](...x) }; } catch (e) { return { ok: false, error: e.message }; } });
  for (const ch of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem', 'bg:read', 'bg:pick', 'bg:clear', 'update:info']) ipcMain.handle(ch, () => null);
  const T = (f) => async (_e, ...x) => { try { return { ok: true, value: await f(...x) }; } catch (e) { return { ok: false, error: e.message, code: e.code }; } };
  for (const m of ['status', 'login', 'logout', 'list', 'detail', 'create', 'join', 'unlock', 'invite', 'member', 'log', 'share', 'download', 'preview', 'sync', 'unlink']) {
    const fn = { member: (id, uid, p) => team.setMember(id, uid, p) }[m] ?? ((...x) => team[m](...x));
    ipcMain.handle('team:' + m, T(fn));
  }
  // Preload with the team bridge.
  const pre = path.join(__dirname, 'shot-preload-team.js');
  fs.writeFileSync(pre, fs.readFileSync(path.join(__dirname, 'shot-preload.js'), 'utf8').replace("  update: {", "  team: Object.fromEntries(['status','login','logout','list','detail','create','join','unlock','invite','member','log','share','download','preview','sync','unlink'].map((m) => [m, (...a) => ipcRenderer.invoke('team:' + m, ...a)])),\n  update: {"));

  const out = path.join(__dirname, 'shots40'); fs.mkdirSync(out, { recursive: true });
  const shot = async (n) => { await wait(400); fs.writeFileSync(path.join(out, n + '.png'), (await win.webContents.capturePage()).toPNG()); };
  const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&(!t||x.textContent.includes(t)));const setv=(el,v)=>{el.value=v;el.dispatchEvent(new Event('input',{bubbles:true}))};${code}})()`).catch((e) => { console.log('JSERR ' + String(e).slice(0, 200)); return 'ERR'; });
  win = new BrowserWindow({ width: 1500, height: 920, show: true, webPreferences: { preload: pre, contextIsolation: true } });
  win.webContents.on('console-message', (_e, l, m) => { if (l >= 2) console.log('CONSOLE ' + m.slice(0, 200)); });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(700);
  await js(`localStorage.clear();const pw=document.querySelector('.lock input');if(pw){pw.value='demo-master';document.querySelector('.lock .btn.pri').click();}await s(2200);`);
  const res = {};
  // 1) team page -> login
  await js(`[...document.querySelectorAll('.rail>.rb')].find(x=>x.title==='团队').click();await s(900);`);
  res.loginShown = await js(`return !!document.querySelector('.tm-login')`);
  await shot('01-login');
  await js(`const i=document.querySelectorAll('.tm-login input');setv(i[0],'zhangsan');setv(i[1],'zhangsan-Pass-1234');q('.tm-login .btn.pri','登录').click();await s(1500);`);
  res.afterLogin = await js(`return document.querySelector('.tm-empty')?.innerText.replace(/\\n/g,' | ')`);
  // 2) create team
  await js(`q('.tm-empty .btn.pri','新建团队').click();await s(400);const i=document.querySelectorAll('.mask input');setv(i[0],'运维一组');setv(i[1],'team-pass-123');setv(i[2],'team-pass-123');await s(100);`);
  await shot('02-create-team');
  await js(`q('.mask .btn.pri','创建').click();await s(1500);`);
  res.teamHead = await js(`return document.querySelector('.tm-head')?.innerText.replace(/\\n/g,' ')`);
  // 3) share project
  await js(`q('.tm-head .btn.pri','共享项目到团队').click();await s(500);`);
  await shot('03-share');
  await js(`q('.mask .btn.pri','共享').click();await s(1800);`);
  res.projects = await js(`return [...document.querySelectorAll('.tm-tr.p:not(.th)')].map(r=>r.innerText.replace(/\\n/g,' '))`);
  // 4) invite lisi + wangwu (add through the server as if they joined), then member list
  await js(`q('.tm-head .btn','邀请成员').click();await s(400);q('.mask .btn.pri','生成邀请码').click();await s(900);`);
  res.inviteCode = await js(`return document.querySelector('.tm-code')?.textContent`);
  await shot('04-invite');
  await js(`q('.mask .btn','关闭').click();await s(300);`);
  const tId = (await team.list())[0].id;
  for (const [u, role] of [['lisi', 'member'], ['wangwu', 'viewer']]) {
    const tok = (await api('POST', '/api/v1/auth/login', { username: u, password: `${u}-Pass-1234` })).token;
    const ownerTok = s.getSecret('passwords', 'account:token');
    const inv = await api('POST', `/api/v1/teams/${tId}/invites`, { role }, ownerTok);
    await api('POST', '/api/v1/teams/join', { code: inv.code }, tok);
  }
  // 5) lisi changes app-01's port and password via the API (as his client would), so a sync has pull + a conflict.
  const tp = (await team.detail(tId)).projects[0];
  const lisiTok = (await api('POST', '/api/v1/auth/login', { username: 'lisi', password: 'lisi-Pass-1234' })).token;
  const full = await api('GET', `/api/v1/teams/${tId}/projects/${tp.id}`, null, lisiTok);
  const appItem = full.items.find((i) => i.kind === 'conn' && i.data.name === 'app-01');
  const dbItem = full.items.find((i) => i.kind === 'conn' && i.data.name === 'db-master');
  const pwKey = `conn:${appItem.key}:password`;
  const pwItem = full.secrets.find((x) => x.key === pwKey);
  const items = [...full.items.map((i) => ({ kind: i.kind, key: i.key, data: i.data })), ...full.secrets.map((x) => ({ kind: 'secret', key: x.key, data: x.data }))]
    .map((i) => (i.key === dbItem.key ? { ...i, data: { ...i.data, port: 13306 }, dirty: true } : i.key === pwKey ? { ...i, data: pwItem.data.replace(/.$/, 'A'), dirty: true } : i));
  await api('POST', `/api/v1/teams/${tId}/projects/${tp.id}/commit`, { base: full.revision, items, prodConfirmed: true }, lisiTok);
  // Locally, zhangsan also changes app-01's password -> conflict on the secret.
  s.setSecret('passwords', s.data.connections.find((c) => c.name === 'app-01').id, 'zhangsan-new-pw');
  await js(`location.reload();`); await wait(1500);
  await js(`const pw=document.querySelector('.lock input');if(pw){pw.value='demo-master';document.querySelector('.lock .btn.pri').click();}await s(2200);`);
  await js(`[...document.querySelectorAll('.rail>.rb')].find(x=>x.title==='团队').click();await s(1500);`);
  res.members = await js(`return [...document.querySelectorAll('.tm-tr.m:not(.th)')].map(r=>r.innerText.replace(/\\n/g,' '))`);
  await shot('05-team-page');
  // 6) tree shows 团队项目 section + sync icon
  await js(`[...document.querySelectorAll('.rail>.rb')].find(x=>x.title.startsWith('项目')).click();await s(700);`);
  res.treeHeaders = await js(`return [...document.querySelectorAll('.side .side-sh')].map(x=>x.textContent)`);
  res.teamBadge = await js(`return [...document.querySelectorAll('.side .grp .pj-team')].map(x=>x.textContent)`);
  await shot('06-tree');
  // 7) sync dialog: pull (db port), conflict on the password (value hidden)
  await js(`document.querySelector('.side .grp .pj-team').click();await s(2000);`);
  res.syncDlg = await js(`return document.querySelector('.ts')?.innerText.replace(/\\n/g,' | ')`);
  res.secretHidden = await js(`return !document.body.innerText.includes('zhangsan-new-pw') && !document.body.innerText.includes('app-pw')`);
  res.btnBlocked = await js(`return q('.mask .dlg-foot .btn.pri')?.textContent`);
  await shot('07-sync-conflict');
  await js(`q('.ts-pk','用我的').click();await s(300);`);
  res.btnReady = await js(`return q('.mask .dlg-foot .btn.pri')?.textContent`);
  await shot('08-sync-resolved');
  await js(`q('.mask .dlg-foot .btn.pri').click();await s(800);`);
  res.prodConfirm = await js(`return [...document.querySelectorAll('.mask .dlg')].pop()?.innerText.replace(/\\n/g,' | ')`);
  await shot('09-prod-confirm');
  await js(`[...document.querySelectorAll('.mask .btn')].find(b=>b.textContent==='确认提交').click();await s(2500);`);
  res.afterSync = { dbPort: s.data.connections.find((c) => c.name === 'db-master').port };
  const fullAfter = await api('GET', `/api/v1/teams/${tId}/projects/${tp.id}`, null, lisiTok);
  res.serverRevision = fullAfter.revision;
  // 8) team log
  await js(`[...document.querySelectorAll('.rail>.rb')].find(x=>x.title==='团队').click();await s(1500);`);
  res.log = await js(`return [...document.querySelectorAll('.tm-tr.l')].slice(0,6).map(r=>r.innerText.replace(/\\n/g,' '))`);
  await js(`document.querySelector('.tm-log')?.scrollIntoView();await s(300);`);
  await shot('10-team-log');
  console.log('RES ' + JSON.stringify(res, null, 1));
  console.log('DONE');
  seed.kill(); a.closeAll(); fs.rmSync(pre, { force: true });
  app.exit(0);
});
