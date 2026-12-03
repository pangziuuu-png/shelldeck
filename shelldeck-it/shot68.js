// Redesign stage 2a: SSH tab (header strip, read-only bar, side panel tabs, SFTP list) against
// the test SSH server (servers.js on 127.0.0.1:2222). Asserts, then screenshots.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api } = require(path.join(APP, 'main', 'api'));
app.disableHardwareAcceleration();
setTimeout(() => { console.log('TIMEOUT'); app.exit(1); }, 120000);

const PORT = Number(process.env.SSH_PORT || 2222);
const s = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 's68-')));
s.unlock('demo-master');
let win;
const api = new Api(s, (ch, ...a) => win && !win.isDestroyed() && win.webContents.send(ch, ...a));
api.saveProject({ name: 'liteaiss', code: 'LITEAISS' });
const env = (k) => s.data.envs.find((e) => e.kind === k);
const base = { id: '', type: 'ssh', host: '127.0.0.1', port: PORT, username: 'test', jumpChain: [], confirmDanger: true, owner: 'personal', createdAt: 0 };
api.saveConnection({ ...base, envId: env('dev').id, name: 'app-01', readOnly: false }, 'test');
api.saveConnection({ ...base, envId: env('prod').id, name: 'prod-01', readOnly: true }, 'test');
s.save(); s.lock();
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) {
  ipcMain.handle('api:' + m, async (_e, ...a) => { try { return { ok: true, value: await api[m](...a) }; } catch (e) { return { ok: false, error: e.message }; } });
}
for (const ch of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'dlg:saveFile', 'diag', 'os:openLocal', 'os:showItem', 'bg:read', 'bg:pick', 'bg:clear', 'update:info', 'update:busy']) ipcMain.handle(ch, () => null);
for (const m of ['status', 'login', 'logout', 'overview', 'localState', 'share', 'download', 'preview', 'sync', 'detach']) ipcMain.handle('team:' + m, () => ({ ok: true, value: { loggedIn: false } }));

const out = path.join(__dirname, 'shots68'); fs.mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = [];
const ok = (n, c, d) => { checks.push({ n, pass: !!c }); console.log((c ? 'PASS ' : 'FAIL ') + n + (c ? '' : '  ' + JSON.stringify(d).slice(0, 600))); };
const shot = async (n) => { await wait(400); fs.writeFileSync(path.join(out, n + '.png'), (await win.webContents.capturePage()).toPNG()); };
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&(!t||x.textContent.includes(t)));${code}})()`).catch((e) => 'JSERR ' + e);
const EMOJI = '/[\\u{1F300}-\\u{1FAFF}\\u2190-\\u21FF\\u2300-\\u23FF\\u2600-\\u27BF\\u2B00-\\u2BFF]/u';

const openConn = (name) => js(`[...document.querySelectorAll('.rail .rb')].find(x=>x.title&&x.title.includes('项目')).click();await s(600);
  [...document.querySelectorAll('.tab')].find(t=>t.textContent.includes('项目'))?.click();await s(400);
  let card;for(let i=0;i<20&&!card;i++){card=[...document.querySelectorAll('.pp-card')].find(x=>x.offsetParent&&x.textContent.includes('${name}'));if(!card)await s(150);}
  card.querySelector('.pp-open').click();
  for(let i=0;i<40&&!document.querySelector('.pane.on .sftp-files .list .frow, .pane.on .sftp-files .list .d');i++)await s(200);await s(600);
  const pi=document.querySelector('.pane.on .sftp-files .sftp-path input');pi.value='/conf';pi.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'}));
  for(let i=0;i<20&&!document.querySelector('.pane.on .sftp-files .frow[data-f]');i++)await s(150);await s(300);`);

app.whenReady().then(async () => {
  win = new BrowserWindow({ width: 1440, height: 860, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  win.webContents.on('console-message', (_e, l, m) => { if (l >= 2) console.log('CONSOLE ' + m.slice(0, 250)); });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(800);
  await js(`localStorage.clear();location.reload();`); await wait(1500);
  await js(`const pw=document.querySelector('.lock input');if(pw){pw.value='demo-master';document.querySelector('.lock .btn.pri').click();}await s(2200);`);
  await openConn('app-01');
  // Count flash toasts and clipboard writes from here on.
  await js(`window.__w=0;window.__f=0;const o=navigator.clipboard.writeText.bind(navigator.clipboard);navigator.clipboard.writeText=(t)=>{window.__w++;return o(t);};
    new MutationObserver(m=>m.forEach(r=>r.addedNodes.forEach(n=>{if(n.classList&&n.classList.contains('flash'))window.__f++;}))).observe(document.body,{childList:true,subtree:true});`);
  const type = (t) => js(`const ta=document.querySelector('.pane.on .xterm-helper-textarea');ta.focus();document.execCommand('insertText',false,${JSON.stringify(t)});await s(100);`);
  await type('for i in $(seq 1 200); do echo line-$i AvsCloudRestClient; done\r'); await wait(1500);
  // Open search, type a term, press next / previous several times.
  const sr = await js(`document.querySelector('.pane.on .ctool button[title^="终端内搜索"]').click();await s(300);
    const inp=document.querySelector('.pane.on input[placeholder^="搜索终端输出"]');
    inp.value='AvsCloudRestClient';inp.dispatchEvent(new Event('input'));await s(300);
    const btn=(t)=>[...document.querySelectorAll('.pane.on button')].find(b=>b.title&&b.title.startsWith(t));
    const c=(b)=>{const r=b.getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};};
    return {n:c(btn('下一个')),p:c(btn('上一个'))}`);
  console.log('search ran', JSON.stringify(sr));
  // Real mouse clicks on the search bar's arrows (the user's case: mousedown inside the terminal box).
  for (let i = 0; i < 4; i++) for (const pt of [sr.n, sr.p]) {
    win.webContents.sendInputEvent({ type: 'mouseDown', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
    win.webContents.sendInputEvent({ type: 'mouseUp', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
    await wait(200);
  }
  const cnt = await js(`return document.querySelector('.pane.on .term-search .d')?.textContent`);
  console.log('search count', cnt);
  // Streaming output while a match is selected.
  await type('for i in $(seq 1 100); do echo more-$i; done\r'); await wait(1500);
  const a = await js(`return {w:window.__w,f:window.__f}`);
  ok('search arrows and output do not copy or toast', a.w === 0 && a.f === 0, a);
  await shot('search');
  // A real mouse drag selection still copies.
  const r = await js(`const b=document.querySelector('.pane.on .xterm-screen').getBoundingClientRect();return {x:Math.round(b.x+20),y:Math.round(b.y+30)}`);
  const wc = win.webContents;
  wc.sendInputEvent({ type: 'mouseDown', x: r.x, y: r.y, button: 'left', clickCount: 1 });
  for (let i = 1; i <= 8; i++) { wc.sendInputEvent({ type: 'mouseMove', x: r.x + i * 25, y: r.y, button: 'left', modifiers: ['leftButtonDown'] }); await wait(30); }
  wc.sendInputEvent({ type: 'mouseUp', x: r.x + 200, y: r.y, button: 'left', clickCount: 1 });
  await wait(600);
  const b2 = await js(`return {w:window.__w,f:window.__f}`);
  ok('mouse selection copies once', b2.w === 1 && b2.f === 1, b2);
  console.log(`DONE ${checks.filter((c) => c.pass).length}/${checks.length}`);
  app.exit(0);
});
