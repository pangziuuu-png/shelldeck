// v0.16.1 sidebar search: name / IP / type / env / console URL, multi-term, highlight, Enter opens,
// Esc clears, Ctrl+Shift+K focuses, folding restored after clearing, typing never loses focus.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api } = require(path.join(APP, 'main', 'api'));
app.disableHardwareAcceleration();
const s = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 's27-'))); s.unlock('demo-master');
let win;
const api = new Api(s, (ch, ...a) => win && win.webContents.send(ch, ...a));
api.saveProject({ name: 'liteaiss' });
api.saveProject({ name: '某银行项目' });
const env = (p, k) => s.data.envs.find((e) => e.kind === k && s.data.projects.find((x) => x.id === e.projectId).name === p);
const mk = (e, name, type, host, port) => api.saveConnection({ id: '', envId: e.id, name, type, host, port, username: 'root', jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0 });
mk(env('liteaiss', 'prod'), 'app-01', 'ssh', '172.16.28.54', 22);
mk(env('liteaiss', 'dev'), '131-ssh', 'ssh', '172.16.28.131', 22);
mk(env('liteaiss', 'dev'), '131-redis', 'redis', '172.16.28.131', 6379);
mk(env('liteaiss', 'dev'), '131-mysql', 'mysql', '172.16.28.131', 3306);
mk(env('某银行项目', 'test'), 'bank-redis', 'redis', '10.20.1.5', 6379);
mk(env('某银行项目', 'prod'), 'bank-pg', 'pg', '10.20.9.9', 5432);
api.consoleSave({ id: '', envId: env('liteaiss', 'dev').id, name: 'Nacos', url: 'http://{ip}:8848/nacos' });
api.consoleSave({ id: '', envId: env('某银行项目', 'test').id, name: 'PowerJob', url: 'http://{ip}:7700' });
s.save(); s.lock();
const opened = [];
api.openUrl = async (u) => { opened.push(u); };
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) ipcMain.handle('api:' + m, async (_e, ...a) => { try { return { ok: true, value: await api[m](...a) }; } catch (e) { return { ok: false, error: e.message }; } });
for (const c of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem']) ipcMain.handle(c, () => null);
async function shot(name) { fs.mkdirSync(path.join(__dirname, 'shots27'), { recursive: true }); fs.writeFileSync(path.join(__dirname, 'shots27', name + '.png'), (await win.webContents.capturePage()).toPNG()); }
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));${code}})()`).catch((e) => { console.log('JSERR ' + String(e).slice(0, 200)); return 'ERR'; });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** Visible tree items (connections + consoles), as plain names. */
const visible = () => js(`return [...document.querySelectorAll('.side-tree .h')].map(r=>r.querySelector('span:not(.ty):not(.sv-ic)')?.textContent.trim());`);
const count = () => js(`return document.querySelector('.side-search-n').textContent;`);
/** Type with real key events, one char at a time, checking focus after each. */
async function type(text, gap = 120) {
  let lost = 0;
  for (const ch of text) {
    win.webContents.sendInputEvent({ type: 'char', keyCode: ch });
    await wait(gap);
    if (!(await js(`return document.activeElement===document.querySelector('.side-search');`))) lost++;
  }
  return lost;
}
const key = async (keyCode, modifiers = []) => { win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers }); win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers }); await wait(150); };
const clearBox = async () => { await js(`const i=document.querySelector('.side-search');i.focus();i.select();`); await key('Backspace'); };
app.whenReady().then(async () => {
  win = new BrowserWindow({ width: 1300, height: 900, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  win.webContents.on('console-message', (_e, l, msg) => { if (l >= 2) console.log('CONSOLE ' + msg.slice(0, 200)); });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(700);
  await js(`localStorage.clear();const pw=document.querySelector('.lock input');pw.value='demo-master';document.querySelector('.lock .btn.pri').click();await s(1800);`);
  const res = {};
  res.all = (await visible()).length;
  // Fold 某银行项目 first: search must still find inside it, and clearing restores the fold.
  await js(`[...document.querySelectorAll('.side-tree .grp')].find(x=>x.textContent.includes('某银行项目')).click();await s(200);`);
  res.foldedVisible = (await visible()).length;
  // Turn on LAN receiving so the 1 s refresh is running while we type (regression for the focus bug).
  await js(`[...document.querySelectorAll('.rail>.rb')].find(x=>x.title==='局域网传输').click();await s(500);[...document.querySelectorAll('.lan-panel .btn.pri')].find(b=>b.textContent.includes('开启接收')).click();await s(600);`);
  // Ctrl+Shift+K focuses the box.
  await key('K', ['control', 'shift']);
  res.shortcutFocuses = await js(`return document.activeElement===document.querySelector('.side-search');`);
  // By IP fragment: finds both liteaiss dev and the bank env (folded project opens while searching).
  res.lostFocusTypingIp = await type('10.20');
  res.valueAfterIp = await js(`return document.querySelector('.side-search').value;`);
  res.byIp = await visible(); res.byIpCount = await count();
  res.highlight = await js(`return [...document.querySelectorAll('.side-tree mark')].map(m=>m.textContent);`);
  await shot('01-search-ip');
  // By type word: "redis" -> both redis connections across projects.
  await clearBox(); res.lostFocusTypingType = await type('redis');
  res.byType = await visible();
  // Multi-term: "redis 测试" -> only the bank test redis.
  await clearBox(); await type('redis 测试');
  res.multi = await visible();
  // Console URL: "8848" finds Nacos via its resolved URL.
  await clearBox(); await type('8848');
  res.byConsolePort = await visible();
  // Enter opens the first hit (a console -> browser).
  await key('Enter'); await wait(400);
  res.enterOpened = opened.slice(-1)[0];
  // No results.
  await clearBox(); res.valueBeforeZ = await js(`return document.querySelector('.side-search').value;`); await type('zzz'); res.valueAfterZ = await js(`return document.querySelector('.side-search').value;`);
  res.noneCount = await count();
  res.noneMsg = await js(`return document.querySelector('.side-noresult')?.innerText;`);
  await shot('02-no-result');
  // Esc clears and restores the folded project.
  await key('Escape'); await wait(200);
  res.afterEsc = { value: await js(`return document.querySelector('.side-search').value;`), visible: (await visible()).length, folded: (await visible()).length === res.foldedVisible };
  console.log('RES ' + JSON.stringify(res, null, 1));
  console.log('DONE');
  api.closeAll(); app.quit();
});
app.on('window-all-closed', () => app.quit());
