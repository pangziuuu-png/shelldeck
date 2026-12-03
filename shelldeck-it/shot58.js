// Redesign stage 1: app frame (title bar, rail, status bar) + home page in the real renderer.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api } = require(path.join(APP, 'main', 'api'));
app.disableHardwareAcceleration();
setTimeout(() => { console.log('TIMEOUT'); app.exit(1); }, 90000);
const out = path.join(__dirname, 'shots58'); fs.mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = [];
const ok = (n, c, d) => { checks.push({ n, pass: !!c }); console.log((c ? 'PASS ' : 'FAIL ') + n + (c ? '' : '  ' + JSON.stringify(d).slice(0, 500))); };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 's58-'));
const s = new Store(tmp); s.unlock('demo-master');
let win;
const a = new Api(s, (ch, ...x) => win && !win.isDestroyed() && win.webContents.send(ch, ...x));
a.saveProject({ name: 'liteaiss', code: 'LITEAISS' });
const env = (k) => s.data.envs.find((e) => e.kind === k);
const base = (envId, name, extra = {}) => ({ id: '', envId, name, type: 'ssh', host: '10.0.0.1', port: 22, username: 'root', jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0, ...extra });
a.saveConnection(base(env('prod').id, '172.16.28.54', { host: '172.16.28.54', readOnly: true }), 'x');
a.saveConnection(base(env('dev').id, '172.16.28.131-redis', { type: 'redis', host: '172.16.28.131', port: 6379 }), 'x');
a.saveConnection(base(env('test').id, '10.255.60.221', { host: '10.255.60.221', username: 'ops' }), 'x');
// recent use + blocked ops (today) + an expiring certificate
const now = Date.now();
s.data.connections[1].lastUsedAt = now - 60000; s.data.connections[2].lastUsedAt = now - 20 * 60000; s.data.connections[0].lastUsedAt = now - 50 * 60000;
s.addHistory({ connId: s.data.connections[0].id, kind: 'shell', text: 'rm -rf /data/logs/linglong/*.log', blocked: true });
s.addHistory({ connId: s.data.connections[0].id, kind: 'shell', text: 'ls -la', blocked: false });
s.data.certs.push({ id: 'k1', name: 'liteaiss-prod-ca', kind: 'ca', envId: env('prod').id, notAfter: new Date(now + 18 * 86400000).toISOString(), fingerprint: 'x' });
s.save(); s.lock();
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) ipcMain.handle('api:' + m, async (_e, ...x) => { try { return { ok: true, value: await a[m](...x) }; } catch (e) { return { ok: false, error: e.message }; } });
for (const ch of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem', 'bg:read', 'bg:pick', 'bg:clear', 'update:info', 'update:busy']) ipcMain.handle(ch, () => null);
for (const m of ['status', 'login', 'logout', 'overview', 'localState', 'share', 'download', 'preview', 'sync', 'detach']) ipcMain.handle('team:' + m, () => ({ ok: true, value: { loggedIn: false } }));

app.whenReady().then(async () => {
  win = new BrowserWindow({ width: 1000, height: 600, show: true, webPreferences: { preload: path.join(APP, 'main', 'preload.js'), contextIsolation: true, sandbox: true, zoomFactor: 0.625 } });
  win.webContents.on('console-message', (_e, l, m) => { if (l >= 2) console.log('CONSOLE ' + m.slice(0, 200)); });
  await win.webContents.session.clearStorageData({ storages: ['localstorage'] });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(800);
  win.webContents.setZoomFactor(0.625);
  const js = (c) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&(!t||x.textContent.includes(t)));${c}})()`).catch((e) => 'JSERR ' + e);
  const lk = await js(`for(let i=0;i<20&&!document.querySelector('.lock .box');i++)await s(100);const b=document.querySelector('.lock .box');return {text:b?.textContent, title:b?.title}`);
  ok('lock screen: no data directory line (moved to settings), path only in the tooltip', !/数据目录/.test(lk.text || '') && /数据目录/.test(lk.title || ''), lk);
  await js(`const pw=document.querySelector('.lock input');if(pw){pw.value='demo-master';document.querySelector('.lock .btn.pri').click();}await s(2800);[...document.querySelectorAll('.rail .rb')].find(b=>b.title==='主页').click();await s(900);`);
  const f = await js(`return {
    railIcons: document.querySelectorAll('.rail .rb > svg.od-icon').length, railEmoji: [...document.querySelectorAll('.rail .rb')].some(b=>/[\\u{1F300}-\\u{1FAFF}\\u2190-\\u23FF\\u2600-\\u27BF]/u.test(b.textContent)),
    certBadge: [...document.querySelectorAll('.rail .rb')].find(b=>b.title.startsWith('证书'))?.querySelector('.bdg')?.textContent,
    search: !!document.querySelector('.title .gsearch'), kbd: document.querySelector('.title .gsearch .kbd')?.textContent,
    theme: !!document.querySelector('.title .tools .ibtn'), lockb: !!document.querySelector('.rail .rb.lockb'),
    status: document.querySelector('.status')?.textContent }`);
  ok('rail: 12 line icons (no emoji) incl. lock', f.railIcons === 12 && !f.railEmoji && f.lockb, f);
  ok('rail: certificate badge = 1 (expires in 18 days)', f.certBadge === '1', f.certBadge);
  ok('title: global search with Ctrl+H, theme button', f.search && f.kbd === 'Ctrl+H' && f.theme, f);
  ok('status bar: unlocked, 3 connections, encrypted note', /已解锁/.test(f.status) && /3 个连接/.test(f.status) && /加密保存/.test(f.status), f.status);
  const hm = await js(`for(let i=0;i<20&&!document.querySelector('.home .stat');i++)await s(150);await s(400);return {stats:[...document.querySelectorAll('.home .stat')].map(x=>x.textContent), recent:[...document.querySelectorAll('.home .rc .nm')].map(x=>x.textContent), when:[...document.querySelectorAll('.home .rc .when')].map(x=>x.textContent), alerts:[...document.querySelectorAll('.home .alert .t1')].map(x=>x.textContent)}`);
  ok('home: 4 stats incl. "今天拦截的危险操作" = 1', hm.stats.length === 4 && hm.stats[3].startsWith('1') && hm.stats[3].includes('今天拦截'), hm.stats);
  ok('home: recent use sorted, relative times', hm.recent[0] === '172.16.28.131-redis' && hm.when[0] === '1 分钟前', hm);
  ok('home: 需要留意 lists cert, blocked op, prod read-only', hm.alerts.some((t) => t.includes('18 天')) && hm.alerts.some((t) => t.includes('拦截了一条写操作')) && hm.alerts.some((t) => t.includes('只读保护')), hm.alerts);
  await wait(300); fs.writeFileSync(path.join(out, '1-home-dark.png'), (await win.webContents.capturePage()).toPNG());
  // Ctrl+H focuses the project search from anywhere.
  await js(`[...document.querySelectorAll('.rail .rb')].find(b=>b.title==='工具箱').click();await s(500);`);
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'H', modifiers: ['control'] }); win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'H', modifiers: ['control'] });
  await wait(500);
  ok('Ctrl+H opens project tree and focuses search', await js(`return document.activeElement?.classList.contains('side-search')`), null);
  // Clicking the title-bar search does the same.
  await js(`[...document.querySelectorAll('.rail .rb')].find(b=>b.title==='工具箱').click();await s(400);document.querySelector('.title .gsearch').click();await s(400);`);
  ok('title-bar search button focuses search', await js(`return document.activeElement?.classList.contains('side-search')`), null);
  // Theme toggle.
  await js(`document.querySelector('.title .tools .ibtn').click();await s(400);`);
  ok('theme button switches to light', await js(`return document.documentElement.dataset.theme`) === 'light', null);
  // Settings → 外观与输入 → 连接与日志 shows the data directory with 打开目录 / 复制路径.
  const dd = await js(`[...document.querySelectorAll('.rail .rb')].find(b=>b.title==='设置').click();await s(600);
    const mc=[...document.querySelectorAll('.set-body .mc')].find(x=>x.querySelector('b')?.textContent==='数据目录');
    for(let i=0;i<20&&mc&&mc.querySelector('.mono')?.textContent==='…';i++)await s(150);
    const st=await window.sd.call('state');
    return mc?{st, path:mc.querySelector('.mono')?.textContent, btns:[...mc.querySelectorAll('.btn')].map(x=>x.textContent)}:null`);
  await wait(200); fs.writeFileSync(path.join(out, '4-settings-datadir.png'), (await win.webContents.capturePage()).toPNG());
  ok('settings: data directory with 打开目录 / 复制路径', !!dd && dd.path === tmp && dd.btns.join(',') === '打开目录,复制路径', { dd, tmp });
  await js(`[...document.querySelectorAll('.rail .rb')].find(b=>b.title==='主页').click();await s(500);`);
  fs.writeFileSync(path.join(out, '2-home-light.png'), (await win.webContents.capturePage()).toPNG());
  await js(`document.querySelector('.title .tools .ibtn').click();await s(300);[...document.querySelectorAll('.rail .rb')].find(b=>b.title.startsWith('项目')).click();await s(600);`);
  fs.writeFileSync(path.join(out, '3-projects-dark.png'), (await win.webContents.capturePage()).toPNG());
  // Zoom is remembered per page origin: put it back so other harnesses aren't scaled.
  win.webContents.setZoomFactor(1); await wait(200);
  console.log(`DONE ${checks.filter((x) => x.pass).length}/${checks.length}`);
  app.exit(0);
});
