// Tab bar with long names (the user's screenshot: a long SSH name pushed the next tab's ✕ / dot out
// and overlapped the neighbour). Opens several connections with long names + a 生产 tag + the home
// panel, then measures every tab: nothing may overflow its own tab, every ✕ must be inside its tab.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api } = require(path.join(APP, 'main', 'api'));
app.disableHardwareAcceleration();
const s = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 's45-')));
s.unlock('demo-master');
let win;
const api = new Api(s, (ch, ...a) => win && !win.isDestroyed() && win.webContents.send(ch, ...a));
api.saveProject({ name: 'liteaiss', code: 'LITEAISS' });
const env = (k) => s.data.envs.find((e) => e.kind === k);
const mk = (name, type, envKind, port) => api.saveConnection({ id: '', envId: env(envKind).id, name, type, host: '127.0.0.1', port, username: 'root', jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0 }, 'x');
const c1 = mk('172.16.28.99-LiteAiss-独立部署环境-主节点', 'ssh', 'dev', 1);
const c2 = mk('172.16.28.131-redis', 'redis', 'dev', 2);
const c3 = mk('172.16.28.131-mysql', 'mysql', 'dev', 3);
const c4 = mk('10.8.1.21-生产-应用服务器-非常长的名字-测试截断', 'ssh', 'prod', 4);
s.save(); s.lock();
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) ipcMain.handle('api:' + m, async (_e, ...a) => { try { return { ok: true, value: await api[m](...a) }; } catch (e) { return { ok: false, error: e.message }; } });
for (const ch of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem', 'bg:read', 'bg:pick', 'bg:clear', 'update:info']) ipcMain.handle(ch, () => null);
const out = path.join(__dirname, 'shots45'); fs.mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));${code}})()`).catch((e) => { console.log('JSERR ' + String(e).slice(0, 200)); return 'ERR'; });

app.whenReady().then(async () => {
  win = new BrowserWindow({ width: 1500, height: 700, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(800);
  await js(`localStorage.clear();const pw=document.querySelector('.lock input');if(pw){pw.value='demo-master';document.querySelector('.lock .btn.pri').click();}await s(2200);`);
  // Open the connections (they fail to connect - irrelevant, only the tabs matter), plus 主页.
  for (const c of [c1, c1, c2, c3, c4]) {
    await js(`const row=[...document.querySelectorAll('.side .h.i3')].find(x=>x.textContent.includes(${JSON.stringify(c.name.slice(0, 14))}));row&&row.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await s(700);`);
  }
  await js(`[...document.querySelectorAll('.rail>.rb')].find(x=>x.title==='主页').click();await s(800);`);
  // Measure: every child of a tab must lie within the tab's box; ✕ must be fully inside.
  const m = await js(`return [...document.querySelectorAll('.tabs .tab')].map(t=>{const r=t.getBoundingClientRect();const x=t.querySelector('.x')?.getBoundingClientRect();const kids=[...t.querySelectorAll('*')].filter(e=>e.offsetParent!==null).map(e=>e.getBoundingClientRect());const spill=kids.some(k=>k.right>r.right+0.5||k.left<r.left-0.5);return {text:t.innerText.replace(/\\n/g,' ').slice(0,40),w:Math.round(r.width),xInside:!!x&&x.left>=r.left&&x.right<=r.right,spill,nmCut:(()=>{const n=t.querySelector('.nm');return n?n.scrollWidth>n.clientWidth:false})()}})`);
  fs.writeFileSync(path.join(out, '01-tabs.png'), (await win.webContents.capturePage({ x: 300, y: 30, width: 1200, height: 60 })).toPNG());
  fs.writeFileSync(path.join(out, '02-full.png'), (await win.webContents.capturePage()).toPNG());
  const bad = m.filter((t) => !t.xInside || t.spill);
  console.log(JSON.stringify({ tabs: m, bad: bad.length }, null, 1));
  app.quit();
});
