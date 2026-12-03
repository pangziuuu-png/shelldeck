// Debug: what's under the splitter handle, and does it get pointer events?
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api, GuardBlocked } = require(path.join(APP, 'main', 'api'));
const ports = JSON.parse(fs.readFileSync(path.join(__dirname, 'ports.json'), 'utf8'));
app.disableHardwareAcceleration();
const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'dbg8-')));
store.unlock('demo-master');
const api = new Api(store, () => {});
api.saveProject({ name: 'P' });
const prod = store.data.envs.find((e) => e.kind === 'prod');
api.saveConnection({ id: '', envId: prod.id, host: '127.0.0.1', jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0, name: 'mysql-prod', type: 'mysql', port: ports.mysql.port, username: ports.mysql.user, database: 'shop' }, '');
store.save(); store.lock();
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) {
  ipcMain.handle('api:' + m, async (_e, ...a) => { try { return { ok: true, value: await api[m](...a) }; } catch (e) { return { ok: false, error: e.message }; } });
}
for (const c of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem']) ipcMain.handle(c, () => null);
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1600, height: 960, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  await win.loadFile(path.join(APP, 'renderer', 'index.html'));
  await new Promise((r) => setTimeout(r, 700));
  const js = (c) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));${c}})()`);
  await js(`localStorage.clear();document.querySelector('.lock input').value='demo-master';document.querySelector('.lock .btn.pri').click();await s(1500);
    [...document.querySelectorAll('.side .h.i2')].find(x=>x.textContent.includes('mysql-prod')).dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await s(2500);`);
  const info = await js(`const hs=[...document.querySelectorAll('.sd-split')].filter(x=>x.offsetParent);
    const out=hs.map(h=>{const r=h.getBoundingClientRect();const cx=r.x+r.width/2, cy=r.y+r.height/2;const top=document.elementFromPoint(cx,cy);return {cls:h.className,r:[r.x,r.y,r.width,r.height].map(Math.round),top:top?top.className||top.tagName:null,same:top===h,parent:h.parentElement.className,cs:getComputedStyle(h).display+'/'+getComputedStyle(h).flex}});
    window.__ev=[];for(const h of hs)for(const t of ['pointerdown','pointermove','pointerup'])h.addEventListener(t,e=>__ev.push(t));
    return out;`);
  console.log('INFO', JSON.stringify(info));
  const h = info[0];
  const dbg = win.webContents.debugger; dbg.attach('1.3');
  const m = (type, x, y, extra = {}) => dbg.sendCommand('Input.dispatchMouseEvent', { type, x, y, button: 'left', ...extra });
  const x = h.r[0] + h.r[2] / 2, y = h.r[1] + 300;
  await m('mouseMoved', x, y, { button: 'none' }); await m('mousePressed', x, y, { clickCount: 1, buttons: 1 });
  await m('mouseMoved', x + 60, y, { buttons: 1 }); await m('mouseMoved', x + 120, y, { buttons: 1 }); await m('mouseReleased', x + 120, y, { clickCount: 1, buttons: 0 });
  await new Promise((r) => setTimeout(r, 300));
  console.log('INFO ev', JSON.stringify(await js('return __ev')), JSON.stringify(await js("return [document.querySelector('.sq-left').getBoundingClientRect().width, localStorage.getItem('sd.split.sql.tree')]")));
  api.closeAll(); app.quit();
});
