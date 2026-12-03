// v0.11 home redesign + rail ▤ side-toggle (merges old « button).
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api } = require(path.join(APP, 'main', 'api'));
const ports = JSON.parse(fs.readFileSync(path.join(__dirname, 'ports.json'), 'utf8'));
app.disableHardwareAcceleration();
const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 's19-')));
store.unlock('demo-master');
let win;
const api = new Api(store, (ch, ...a) => win && win.webContents.send(ch, ...a));
api.saveProject({ name: 'liteaiss' });
const prod = store.data.envs.find((e) => e.kind === 'prod');
const dev = store.data.envs.find((e) => e.kind === 'dev');
// A production read-only redis -> should surface a "需要注意" alert.
api.saveConnection({ id: '', envId: prod.id, host: '127.0.0.1', jumpChain: [], readOnly: true, confirmDanger: true, owner: 'personal', createdAt: 0, name: 'redis-prod', type: 'redis', port: ports.redis, redis: { mode: 'standalone', db: 0 } }, 'redispw');
api.saveConnection({ id: '', envId: dev.id, host: '127.0.0.1', jumpChain: [], readOnly: false, confirmDanger: false, owner: 'personal', createdAt: 0, name: 'mysql-dev', type: 'mysql', port: (ports.mysql.port || ports.mysql), database: 'mysql' }, 'mysqlpw');
// Mark both as recently used so the "最近使用" list fills.
for (const c of store.data.connections) c.lastUsedAt = Date.now() - Math.random() * 3600000;
store.save(); store.lock();
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) ipcMain.handle('api:' + m, async (_e, ...a) => { try { return { ok: true, value: await api[m](...a) }; } catch (e) { return { ok: false, error: e.message }; } });
for (const c of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem']) ipcMain.handle(c, () => null);
async function shot(name) { fs.mkdirSync(path.join(__dirname, 'shots19'), { recursive: true }); fs.writeFileSync(path.join(__dirname, 'shots19', name + '.png'), (await win.webContents.capturePage()).toPNG()); }
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&x.textContent.includes(t));${code}})()`).catch((e) => { console.log('JSERR ' + String(e).slice(0, 200)); throw e; });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
app.whenReady().then(async () => {
  win = new BrowserWindow({ width: 1500, height: 920, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  win.webContents.on('console-message', (_e, _l, msg) => { if (/error|Error|undefined|null/.test(msg)) console.log('CONSOLE ' + msg.slice(0, 200)); });
  await win.loadFile(path.join(APP, 'renderer', 'index.html'));
  await wait(700);
  const res = {};
  await js(`localStorage.clear();const pw=document.querySelector('.lock input');pw.value='demo-master';document.querySelector('.lock .btn.pri').click();await s(1500);`);
  // Home is the default tab.
  res.tabTitle = await js(`return [...document.querySelectorAll('.tab')].map(t=>t.textContent.replace('✕','').trim());`);
  res.hasHi = await js(`return !!document.querySelector('.home .hi');`);
  res.stats = await js(`return [...document.querySelectorAll('.home .stat .n')].map(x=>x.textContent);`);
  res.recentCount = await js(`return document.querySelectorAll('.home .recent .rc').length;`);
  res.alertCount = await js(`return document.querySelectorAll('.home .alert .al').length;`);
  res.railOnBefore = await js(`return [...document.querySelectorAll('.rail>.rb.on')].map(x=>x.title||x.textContent);`);
  await shot('01-home');
  console.log('STEP shot1 done');
  // ▤ toggle collapses the project sidebar.
  res.sideVisibleBefore = await js(`const el=document.querySelector('.body .side');return el?getComputedStyle(el).visibility:'NOEL';`);
  console.log('STEP before=' + res.sideVisibleBefore);
  res.hasToggle = await js(`return !!document.querySelector('.rail .side-toggle');`);
  console.log('STEP hasToggle=' + res.hasToggle);
  await js(`document.querySelector('.rail .side-toggle').click();await s(500);`);
  res.sideVisibleAfter = await js(`const el=document.querySelector('.body .side');return el?getComputedStyle(el).visibility:'NOEL';`);
  res.toggleIcon = await js(`return document.querySelector('.rail .side-toggle').textContent;`);
  res.noOldCollapse = await js(`return document.querySelectorAll('.rail .rail-collapse').length;`);
  await shot('02-collapsed');
  // Expand again.
  await js(`document.querySelector('.rail .side-toggle').click();await s(500);`);
  res.sideVisibleReopen = await js(`return getComputedStyle(document.querySelector('.body>.side')).visibility;`);
  // A recent row carries an onclick that opens the connection (not exercised live here).
  res.recentClickable = await js(`return typeof document.querySelector('.home .recent .rc').onclick==='function';`);
  // Rail buttons: side-toggle + the home/panel buttons, by title.
  res.railTitles = await js(`return [...document.querySelectorAll('.rail>.rb')].map(x=>x.title).filter(Boolean);`);
  console.log('RES ' + JSON.stringify(res, null, 1));
  console.log('DONE');
  api.closeAll(); app.quit();
});
app.on('window-all-closed', () => app.quit());
