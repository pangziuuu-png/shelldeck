// Focus regression: with receiving ON (1 s refresh) the user types slowly into every input on the
// LAN page; each keystroke must land and focus must never leave the input.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api } = require(path.join(APP, 'main', 'api'));
app.disableHardwareAcceleration();
const s = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 's24-'))); s.unlock('demo-master');
const api = new Api(s, (ch, ...a) => win && win.webContents.send(ch, ...a));
s.data.lanPort = 47990 + Math.floor(Math.random() * 9);
s.data.lanSaveDir = fs.mkdtempSync(path.join(os.tmpdir(), 's24r-'));
s.save(); s.lock();
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) ipcMain.handle('api:' + m, async (_e, ...a) => { try { return { ok: true, value: await api[m](...a) }; } catch (e) { return { ok: false, error: e.message }; } });
for (const c of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem']) ipcMain.handle(c, () => null);
let win;
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&x.textContent.includes(t));${code}})()`).catch((e) => { console.log('JSERR ' + String(e).slice(0, 200)); return 'ERR'; });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Type text into the nth input of the send column with real key events, slowly. */
async function typeSlow(idx, text, gapMs) {
  await js(`const el=[...document.querySelectorAll('.lan-col')[1].querySelectorAll('input')][${idx}];el.focus();el.select();`);
  const lost = [];
  for (const ch of text) {
    win.webContents.sendInputEvent({ type: 'char', keyCode: ch });
    await wait(gapMs);
    const ok = await js(`const el=[...document.querySelectorAll('.lan-col')[1].querySelectorAll('input')][${idx}];return document.activeElement===el;`);
    if (!ok) lost.push(ch);
  }
  return { value: await js(`return [...document.querySelectorAll('.lan-col')[1].querySelectorAll('input')][${idx}].value;`), lostFocusAfter: lost };
}

app.whenReady().then(async () => {
  win = new BrowserWindow({ width: 1400, height: 880, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(700);
  await js(`localStorage.clear();const pw=document.querySelector('.lock input');pw.value='demo-master';document.querySelector('.lock .btn.pri').click();await s(1500);`);
  await js(`[...document.querySelectorAll('.rail>.rb')].find(x=>x.title==='局域网传输').click();await s(500);`);
  await js(`q('.lan-panel .btn.pri','开启接收').click();await s(800);`);
  const res = { running: await js(`return !!document.querySelector('.lan-on');`) };
  // 400 ms between keys across ~5 s: spans several 1 s refreshes.
  res.ip = await typeSlow(0, '172.16.20.16', 400);
  res.port = await typeSlow(1, '47321', 400);
  res.code = await typeSlow(2, '223232', 400);
  // The countdown text still advances while typing.
  const c1 = await js(`return document.querySelector('.lan-on').textContent;`); await wait(2100);
  res.countdownMoves = c1 !== (await js(`return document.querySelector('.lan-on').textContent;`));
  // Caret position kept mid-edit: put caret in the middle of the IP and type.
  await js(`const el=[...document.querySelectorAll('.lan-col')[1].querySelectorAll('input')][0];el.focus();el.setSelectionRange(3,3);`);
  await wait(1300); // at least one refresh
  win.webContents.sendInputEvent({ type: 'char', keyCode: 'X' });
  await wait(100);
  res.caretKept = await js(`return [...document.querySelectorAll('.lan-col')[1].querySelectorAll('input')][0].value;`);
  console.log('RES ' + JSON.stringify(res, null, 1));
  console.log('DONE');
  api.closeAll(); app.quit();
});
app.on('window-all-closed', () => app.quit());
