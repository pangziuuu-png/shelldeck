// Stage 2 follow-up: SSH panes inside split cells. The header strip must shrink (no host:port, no
// text buttons, no read-only bar) and the terminal must still get the height. Real SSH sessions.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api } = require(path.join(APP, 'main', 'api'));
const ports = JSON.parse(fs.readFileSync(path.join(__dirname, 'ports.json'), 'utf8'));
app.disableHardwareAcceleration();
setTimeout(() => { console.log('TIMEOUT'); app.exit(1); }, 120000);

const s = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 's62-')));
s.unlock('demo-master');
let win;
const api = new Api(s, (ch, ...a) => win && !win.isDestroyed() && win.webContents.send(ch, ...a));
api.saveProject({ name: 'liteaiss', code: 'LITEAISS' });
const env = (k) => s.data.envs.find((e) => e.kind === k);
const base = { id: '', type: 'ssh', host: '127.0.0.1', port: ports.ssh, username: 'test', jumpChain: [], confirmDanger: true, owner: 'personal', createdAt: 0 };
api.saveConnection({ ...base, envId: env('dev').id, name: 'app-01', readOnly: false }, 'test');
api.saveConnection({ ...base, envId: env('prod').id, name: 'prod-01', readOnly: true }, 'test');
s.save(); s.lock();
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) {
  ipcMain.handle('api:' + m, async (_e, ...a) => { try { return { ok: true, value: await api[m](...a) }; } catch (e) { return { ok: false, error: e.message }; } });
}
for (const ch of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'dlg:saveFile', 'diag', 'os:openLocal', 'os:showItem', 'bg:read', 'bg:pick', 'bg:clear', 'update:info', 'update:busy']) ipcMain.handle(ch, () => null);
for (const m of ['status', 'login', 'logout', 'overview', 'localState', 'share', 'download', 'preview', 'sync', 'detach']) ipcMain.handle('team:' + m, () => ({ ok: true, value: { loggedIn: false } }));

const out = path.join(__dirname, 'shots62'); fs.mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = [];
const ok = (n, c, d) => { checks.push({ n, pass: !!c }); console.log((c ? 'PASS ' : 'FAIL ') + n + (c ? '' : '  ' + JSON.stringify(d).slice(0, 700))); };
const shot = async (n) => { await wait(400); fs.writeFileSync(path.join(out, n + '.png'), (await win.webContents.capturePage()).toPNG()); };
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&(!t||x.textContent.includes(t)));${code}})()`).catch((e) => 'JSERR ' + e);

const openConn = (name) => js(`[...document.querySelectorAll('.rail .rb')].find(x=>x.title&&x.title.includes('项目')).click();await s(600);
  const pt=[...document.querySelectorAll('.tab')].find(t=>t.textContent.includes('项目'));
  if(pt){pt.click();}else{[...document.querySelectorAll('.side .grp')].find(r=>r.textContent.includes('liteaiss'))?.click();}await s(500);
  let card;for(let i=0;i<20&&!card;i++){card=[...document.querySelectorAll('.pp-card')].find(x=>x.offsetParent&&x.textContent.includes('${name}'));if(!card)await s(150);}
  card.querySelector('.pp-open').click();
  for(let i=0;i<40&&!document.querySelector('.pane.on .term-wrap .xterm');i++)await s(200);await s(600);`);

app.whenReady().then(async () => {
  win = new BrowserWindow({ width: 1440, height: 860, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  win.webContents.on('console-message', (_e, l, m) => { if (l >= 2) console.log('CONSOLE ' + m.slice(0, 250)); });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(800);
  await js(`localStorage.clear();const pw=document.querySelector('.lock input');if(pw){pw.value='demo-master';document.querySelector('.lock .btn.pri').click();}await s(2200);`);
  await openConn('app-01');
  await openConn('prod-01');
  // 多会话同步 from the tab context menu puts both SSH panes in split cells.
  await js(`q('.tabs .tab','prod-01').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:300,clientY:60}));await s(300);
    q('.ctxmenu .mi','多会话同步')?.click()||q('.ctxmenu > *','多会话同步')?.click();await s(1200);
    for(let i=0;i<30&&document.querySelectorAll('.cell .term-wrap .xterm').length<2;i++)await s(200);await s(800);`);
  const c = await js(`const cells=[...document.querySelectorAll('.cell')];const p=cells.map(c=>c.querySelector('.pane'));
    return {cells:cells.length, inCell:p.every(x=>x&&x.classList.contains('in-cell')),
      barH:p.map(x=>Math.round(x.querySelector(':scope > .ctool')?.getBoundingClientRect().height||0)),
      hp:p.map(x=>!!x.querySelector('.ctool .hp')?.getBoundingClientRect().height), txtBtn:p.map(x=>!!x.querySelector('.ctool .btn.sm')?.getBoundingClientRect().height),
      roBar:p.map(x=>!!x.querySelector(':scope > .ro-bar')?.getBoundingClientRect().height),
      nm:p.map(x=>x.querySelector('.ctool .nm')?.textContent), roTag:p.map(x=>!!x.querySelector('.ctool .tag.t-ro')),
      termH:p.map(x=>Math.round(x.querySelector('.term-wrap')?.getBoundingClientRect().height||0)), sftp:p.map(x=>x.classList.contains('no-sftp'))}`);
  ok('split: two cells, both SSH panes marked in-cell', c.cells === 2 && c.inCell, c);
  ok('split: header strip compressed to ~30px, no host:port, no text buttons', c.barH.every((x) => x > 0 && x <= 32) && !c.hp.some(Boolean) && !c.txtBtn.some(Boolean), c);
  ok('split: read-only bar hidden in a cell, 只读 tag still there', !c.roBar.some(Boolean) && c.roTag.some(Boolean) && c.nm.includes('prod-01'), c);
  ok('split: terminals keep the height, file panel hidden', c.termH.every((x) => x > 200) && c.sftp.every(Boolean), c);
  await shot('1-split-dark');
  console.log(`DONE ${checks.filter((x) => x.pass).length}/${checks.length}`);
  app.exit(0);
});
