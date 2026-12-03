// Redis v8: measure alignment, and drive the inline picker / token flow.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api, GuardBlocked } = require(path.join(APP, 'main', 'api'));
const ports = JSON.parse(fs.readFileSync(path.join(__dirname, 'ports.json'), 'utf8'));
app.disableHardwareAcceleration();

const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 's12d-')));
store.unlock('demo-master');
let win;
const api = new Api(store, (ch, ...a) => win && win.webContents.send(ch, ...a));
api.saveProject({ name: 'liteaiss' });
const dev = store.data.envs.find((e) => e.kind === 'dev');
const rd = api.saveConnection({ id: '', envId: dev.id, host: '127.0.0.1', jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0, name: '172.16.28.131-redis', type: 'redis', port: ports.redis, redis: { mode: 'standalone', db: 0 } }, 'redispw');
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) {
  ipcMain.handle('api:' + m, async (_e, ...a) => {
    try { return { ok: true, value: await api[m](...a) }; }
    catch (e) { if (e instanceof GuardBlocked) return { ok: false, error: e.message, guard: { readOnly: e.readOnly, reason: e.verdict.reason } }; return { ok: false, error: e.message || String(e) }; }
  });
}
for (const c of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem']) ipcMain.handle(c, () => null);

async function shot(name) {
  await win.webContents.capturePage();
  await new Promise((r) => setTimeout(r, 300));
  fs.mkdirSync(path.join(__dirname, 'shots12'), { recursive: true });
  fs.writeFileSync(path.join(__dirname, 'shots12', name + '.png'), (await win.webContents.capturePage()).toPNG());
}
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>{const x=[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&x.textContent.includes(t));if(!x)throw new Error('missing '+sel+' '+t);return x};
  const inp=()=>document.querySelector('.cons-ibox input');const key=(k)=>inp().dispatchEvent(new KeyboardEvent('keydown',{key:k,bubbles:true,cancelable:true}));
  const type=(t)=>{const i=inp();i.focus();for(const ch of t){const ev=new KeyboardEvent('keydown',{key:ch,bubbles:true,cancelable:true});i.dispatchEvent(ev);if(!ev.defaultPrevented){i.setRangeText(ch,i.selectionStart,i.selectionEnd,'end');i.dispatchEvent(new Event('input',{bubbles:true}));}}};
  const rb=(sel)=>{const e=[...document.querySelectorAll(sel)].find(x=>x.offsetParent);const r=e.getBoundingClientRect();return [Math.round(r.top),Math.round(r.bottom)];};
  ${code}})()`);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  const s = (await api.openSession(rd.id)).sid;
  await api.redisCreate(s, 'counter:pv:P00010', 'string', [['148372']], undefined, 'replace', '172.16.28.131-redis');
  for (let i = 1; i <= 4; i++) await api.redisCreate(s, `cart:U0000${i}`, 'hash', [['P00095', '{"qty":2}']], 78000, 'replace', '172.16.28.131-redis');
  api.closeAll();
  store.save(); store.lock();
  win = new BrowserWindow({ width: 1800, height: 1000, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  win.webContents.on('console-message', (_e, level, msg) => { if (level >= 2) console.log('CONSOLE ' + msg); });
  await win.loadFile(path.join(APP, 'renderer', 'index.html'));
  if (process.env.ZOOM) win.webContents.setZoomFactor(Number(process.env.ZOOM));
  await wait(700);
  const res = {};
  res.align = await js(`localStorage.clear();const pw=document.querySelector('.lock input');pw.value='demo-master';document.querySelector('.lock .btn.pri').click();await s(1500);
    q('.side .h.i2','redis').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await s(2500);
    q('.kl .k','counter:pv:P00010').click();await s(1000);
    return {top:[rb('.keys .rp-top'),rb('.det .rp-top')],sub:[rb('.keys .rp-sub'),rb('.det .rp-sub')],colsBottom:[rb('.keys.rp-col'),rb('.det.rp-col')]};`);
  await shot('01-aligned');
  // A: key selected, open picker with "/" then filter "ttl", Enter, Enter.
  res.a = await js(`inp().focus();type('/ttl');await s(300);const open=!!document.querySelector('.ip')?.offsetParent;const first=document.querySelector('.ip-it.on')?.textContent;return {open,first};`);
  await shot('02-picker-with-key');
  res.a2 = await js(`key('Enter');await s(200);const v=inp().value;key('Enter');await s(800);return {filled:v,ran:document.querySelector('.cons-out .out')?.textContent.includes('TTL counter:pv:P00010'),dialogs:document.querySelectorAll('.mask').length};`);
  // B: no key selected -> token stays; Enter refused; Tab; click a key fills it.
  res.b = await js(`document.querySelector('.cons-oh .icon-btn:last-child').click();
    const t=[...document.querySelectorAll('.tab')].find(x=>x.textContent.includes('redis'));
    // Deselect by reopening the tab state: clear selection through a fresh SCAN view.
    inp().value='';inp().focus();
    [...document.querySelectorAll('.cons-in .btn')].find(b=>b.textContent.includes('命令库')).click();await s(300);
    const it=[...document.querySelectorAll('.ip-it')].find(x=>x.textContent.includes('占用内存'));it.dispatchEvent(new MouseEvent('mousedown',{bubbles:true}));await s(200);
    return {value:inp().value,sel:inp().value.slice(inp().selectionStart,inp().selectionEnd)};`);
  // C: fresh tab with no key selected -> token flow.
  res.c = await js(`const t=[...document.querySelectorAll('.tab')].find(x=>x.textContent.includes('redis'));t.querySelector('.x').click();await s(500);
    q('.side .h.i2','redis').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await s(2500);
    inp().value='';inp().focus();
    [...document.querySelectorAll('.cons-in .btn')].find(b=>b.textContent.includes('命令库')).click();await s(300);
    [...document.querySelectorAll('.ip-it')].find(x=>x.textContent.includes('占用内存')).dispatchEvent(new MouseEvent('mousedown',{bubbles:true}));await s(200);
    const v1=inp().value, sel1=inp().value.slice(inp().selectionStart,inp().selectionEnd);
    key('Enter');await s(300);const toastTxt=document.querySelector('.toast')?.textContent||'';const stillThere=inp().value;
    return {v1,sel1,toastTxt,stillThere};`);
  await shot('03-token');
  res.c2 = await js(`q('.kl .k','cart:U00002').click();await s(900);const v=inp().value;key('Enter');await s(800);return {v,ran:document.querySelector('.cons-out .out').textContent.includes('MEMORY USAGE cart:U00002')};`);
  await shot('04-info');
  res.d = await js(`inp().value='INFO memory';key('Enter');await s(800);return {rows:document.querySelectorAll('.cons-info .ci-row').length,raw:/\\\\r\\\\n/.test(document.querySelector('.cons-out .out').textContent)};`);
  await shot('05-info-grid');
  console.log('RES ' + JSON.stringify(res));
  console.log('DONE');
  app.quit();
});
app.on('window-all-closed', () => app.quit());
