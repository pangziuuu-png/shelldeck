// Project tree redesign (Open Design page, 2026-11-28): the user's liteaiss tree, dark + light,
// one connection "connected" (simulated tab state) to show the green dot. Checks the structure.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api } = require(path.join(APP, 'main', 'api'));
app.disableHardwareAcceleration();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 's49-'));
const s = new Store(tmp); s.unlock('demo-master');
let win;
const a = new Api(s, (ch, ...x) => win && !win.isDestroyed() && win.webContents.send(ch, ...x));
a.saveProject({ name: 'liteaiss', code: 'LITEAISS' });
const p = s.data.projects[0];
const env = (k) => s.data.envs.find((e) => e.projectId === p.id && e.kind === k);
const base = (envId, name, extra = {}) => ({ id: '', envId, name, type: 'ssh', host: '127.0.0.1', port: 1, username: 'root', jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0, ...extra });
a.saveConnection(base(env('prod').id, '172.16.28.54', { host: '172.16.28.54' }), 'x');
a.saveConnection(base(env('test').id, '10.255.60.221', { host: '10.255.60.221' }), 'x');
a.saveConnection(base(env('dev').id, '172.16.28.131-ssh', { host: '172.16.28.131' }), 'x');
a.saveConnection(base(env('dev').id, '172.16.28.131-mysql', { type: 'mysql', host: '172.16.28.131', port: 3306 }), 'x');
a.saveConnection(base(env('dev').id, '172.16.28.131-redis', { type: 'redis', host: '172.16.28.131', port: 6379 }), 'x');
a.saveConnection(base(env('dev').id, '172.16.28.131-redis-tls', { type: 'redis', host: '172.16.28.131', port: 6380 }), 'x');
a.saveConnection(base(env('dev').id, '172.16.28.131-es', { type: 'es', host: '172.16.28.131', port: 9200 }), 'x');
for (const k of ['prod', 'test', 'dev']) a.consoleSave({ id: '', envId: env(k).id, name: 'Nacos', url: 'http://{ip}:8848/nacos' });
s.save(); s.lock();
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) ipcMain.handle('api:' + m, async (_e, ...x) => { try { return { ok: true, value: await a[m](...x) }; } catch (e) { return { ok: false, error: e.message }; } });
for (const ch of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem', 'bg:read', 'bg:pick', 'bg:clear', 'update:info', 'update:busy']) ipcMain.handle(ch, () => null);
for (const m of ['status', 'login', 'logout', 'overview', 'localState', 'share', 'download', 'preview', 'sync', 'detach']) ipcMain.handle('team:' + m, () => ({ ok: true, value: { loggedIn: false } }));
const out = path.join(__dirname, 'shots49'); fs.mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&(!t||x.textContent.includes(t)));${code}})()`).catch((e) => { console.log('JSERR ' + String(e).slice(0, 300)); return 'ERR'; });
const checks = [];
const ok = (n, c, d) => { checks.push({ n, pass: !!c }); console.log((c ? 'PASS ' : 'FAIL ') + n + (c ? '' : '  ' + JSON.stringify(d).slice(0, 400))); };
async function shotSide(name) {
  await wait(400);
  const full = await win.webContents.capturePage();
  const [cw] = await win.webContents.executeJavaScript('[window.innerWidth]');
  const k = full.getSize().width / cw;
  const r = await js(`const r=document.querySelector('.side').getBoundingClientRect();return {x:r.left,y:r.top,w:r.width,h:r.height}`);
  const img = full.crop({ x: Math.round(r.x * k), y: Math.round(r.y * k), width: Math.round(r.w * k), height: Math.round(r.h * k) });
  fs.writeFileSync(path.join(out, name + '.png'), img.resize({ width: Math.round(r.w * 1.6), quality: 'best' }).toPNG());
  fs.writeFileSync(path.join(out, name + '-full.png'), full.toPNG());
}
app.whenReady().then(async () => {
  win = new BrowserWindow({ width: 1400, height: 900, show: true, webPreferences: { preload: path.join(APP, 'main', 'preload.js'), contextIsolation: true, sandbox: false } });
  win.webContents.on('console-message', (_e, l, m) => { if (l >= 2) console.log('CONSOLE ' + m.slice(0, 200)); });
  await win.webContents.session.clearStorageData({ storages: ['localstorage'] });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(800);
  await js(`const pw=document.querySelector('.lock input');if(pw){pw.value='demo-master';document.querySelector('.lock .btn.pri').click();}await s(2500);`);
  const st = await js(`return {
    twisty: document.querySelectorAll('.side .twisty').length,
    open: document.querySelectorAll('.side .twisty.open').length,
    envs: [...document.querySelectorAll('.side .env-row')].map(e=>e.dataset.env+':'+e.querySelector('.env-nm').textContent+':'+(e.querySelector('.cnt')?.textContent||'')),
    cats: [...document.querySelectorAll('.side .grp.tg')].map(e=>e.querySelector('.tg-nm').textContent+(e.querySelector('.cnt')?.textContent||'')),
    leaves: document.querySelectorAll('.side .h.i3').length,
    dots: document.querySelectorAll('.side .h.i3 .conn-dot').length,
    on: document.querySelectorAll('.side .conn-dot.on').length,
    api: !!document.querySelector('.side .api-node svg.api-ic'),
    globe: document.querySelectorAll('.side .h.sv .sv-ic svg').length,
    arrows: [...document.querySelectorAll('.side .grp')].some(g=>/[▾▸]/.test(g.textContent)),
    envDot: getComputedStyle(document.querySelector('.side .env-row[data-env=prod] .env-dot')).backgroundColor,
  }`);
  ok('chevrons, all open', st.twisty > 0 && st.twisty === st.open, st);
  ok('no old triangle arrows', !st.arrows, st);
  ok('env rows with colour dot + counts (prod 2, test 2, dev 6)', JSON.stringify(st.envs) === JSON.stringify(['prod:生产:2', 'test:测试:2', 'dev:开发:6']), st.envs);
  ok('category counts', st.cats.includes('缓存2') && st.cats.includes('控制台1'), st.cats);
  ok('every leaf has a state dot, none on yet', st.leaves === 10 && st.dots === 10 && st.on === 0, st);
  ok('api bolt + 3 console globes', st.api && st.globe === 3, st);
  ok('prod dot is orange', /251, 146, 60/.test(st.envDot), st.envDot);
  await shotSide('1-dark');
  // Simulate a live tab for the first SSH: patch nothing in the app, just drive the real code path:
  // open the connection (it will fail to connect to port 1) — then check the dot stays hollow.
  await js(`const r=q('.side .h.i3','172.16.28.54');r.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await s(2500);`);
  ok('failed connection keeps hollow dot', (await js(`return document.querySelectorAll('.side .conn-dot.on').length`)) === 0, null);
  // Collapse 开发 -> chevron not rotated
  await js(`q('.side .env-row','开发').click();await s(400);`);
  const col = await js(`return q('.side .env-row','开发').querySelector('.twisty').className`);
  ok('collapsed env chevron not rotated', col === 'twisty ', col);
  await js(`q('.side .env-row','开发').click();await s(400);`);
  await js(`document.documentElement.setAttribute('data-theme','light');await s(400);`);
  await shotSide('2-light');
  // search still works
  await js(`const i=document.querySelector('.side-search');i.value='redis';i.dispatchEvent(new Event('input',{bubbles:true}));await s(400);`);
  ok('search: 2 redis leaves', (await js(`return document.querySelectorAll('.side .h.i3').length`)) === 2, null);
  await shotSide('3-search');
  console.log(`DONE ${checks.filter((x) => x.pass).length}/${checks.length}`);
  app.quit();
});
