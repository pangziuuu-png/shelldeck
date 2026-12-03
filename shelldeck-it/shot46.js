// Cursor check for the project tree (user: the grab hand showed all the time, even when reaching for
// 打开 / 编辑). Reads the COMPUTED cursor of each element in the real renderer:
//   connection row: default (arrow);  its ✎ / ▶ icons: pointer;  console row: pointer (single click)
//   group header: pointer;  during a drag (body.sd-dragging): move;  after: back to default
// Also screenshots a row on hover to show the ⋮⋮ grip.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api } = require(path.join(APP, 'main', 'api'));
app.disableHardwareAcceleration();
const s = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 's46-')));
s.unlock('demo-master');
let win;
const api = new Api(s, (ch, ...a) => win && !win.isDestroyed() && win.webContents.send(ch, ...a));
api.saveProject({ name: 'liteaiss', code: 'LITEAISS' });
const env = s.data.envs.find((e) => e.kind === 'dev');
api.saveConnection({ id: '', envId: env.id, name: '172.16.28.131-ssh', type: 'ssh', host: '172.16.28.131', port: 22, username: 'root', jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0 }, 'x');
api.saveConnection({ id: '', envId: env.id, name: '172.16.28.131-mysql', type: 'mysql', host: '172.16.28.131', port: 3306, username: 'root', jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0 }, 'x');
s.data.consoles = [{ id: 'cs1', envId: env.id, name: 'Nacos', url: 'http://172.16.28.131:8848/nacos' }];
s.save(); s.lock();
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) ipcMain.handle('api:' + m, async (_e, ...a) => { try { return { ok: true, value: await api[m](...a) }; } catch (e) { return { ok: false, error: e.message }; } });
for (const ch of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem', 'bg:read', 'bg:pick', 'bg:clear', 'update:info']) ipcMain.handle(ch, () => null);
const out = path.join(__dirname, 'shots46'); fs.mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));${code}})()`).catch((e) => { console.log('JSERR ' + String(e).slice(0, 200)); return 'ERR'; });

app.whenReady().then(async () => {
  win = new BrowserWindow({ width: 1100, height: 600, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(800);
  await js(`localStorage.clear();const pw=document.querySelector('.lock input');if(pw){pw.value='demo-master';document.querySelector('.lock .btn.pri').click();}await s(2200);`);
  const res = await js(`
    const cur=(el)=>el?getComputedStyle(el).cursor:'(missing)';
    const conn=[...document.querySelectorAll('.side .h.i3')].find(x=>x.textContent.includes('131-ssh'));
    const cons=document.querySelector('.side .h.sv');
    const grp=document.querySelector('.side .grp');
    const icon=conn?.querySelector('.acts span');
    const r={connRow:cur(conn), connIcon:cur(icon), consoleRow:cur(cons), groupHeader:cur(grp), draggable:conn?.draggable};
    document.body.classList.add('sd-dragging');
    r.duringDragRow=cur(conn); r.duringDragIcon=cur(icon);
    document.body.classList.remove('sd-dragging');
    r.afterDrag=cur(conn);
    return r;`);
  // Hover a row (real mouse move) for the screenshot with the grip.
  const box = await js(`const c=[...document.querySelectorAll('.side .h.i3')].find(x=>x.textContent.includes('131-ssh'));const b=c.getBoundingClientRect();return {x:Math.round(b.left+120),y:Math.round(b.top+b.height/2)}`);
  win.focus(); win.webContents.focus();
  for (const dx of [0, 4, 8]) { win.webContents.sendInputEvent({ type: 'mouseMove', x: box.x + dx, y: box.y }); await wait(120); }
  await wait(400);
  // Synthetic mouse moves don't set :hover in this harness, so apply the same style the :hover
  // rule would (a test-only class with identical declarations) to capture what the user sees.
  await js(`const st=document.createElement('style');st.textContent='.side .h[draggable=true].t-hover::before{opacity:.7}.side .h.t-hover{background:var(--hover)}.side .h.t-hover .acts{display:flex}';document.head.append(st);const c=[...document.querySelectorAll('.side .h.i3')].find(x=>x.textContent.includes('131-ssh'));c.classList.add('t-hover');await s(300);`);
  res.gripVisible = await js(`const c=[...document.querySelectorAll('.side .h.i3')].find(x=>x.textContent.includes('131-ssh'));return getComputedStyle(c,'::before').opacity + ' content=' + getComputedStyle(c,'::before').content`);
  const img = await win.webContents.capturePage({ x: 50, y: 40, width: 270, height: 260 });
  fs.writeFileSync(path.join(out, '01-hover.png'), img.resize({ width: 540, height: 520, quality: 'best' }).toPNG());
  console.log(JSON.stringify(res, null, 1));
  app.quit();
});
