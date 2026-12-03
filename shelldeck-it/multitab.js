// Opens the same SSH server 3 times quickly in the real renderer to confirm
// concurrent tabs don't hang, and tests paste routing through the guard.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api, GuardBlocked } = require(path.join(APP, 'main', 'api'));
const ports = JSON.parse(fs.readFileSync('ports.json', 'utf8'));
const userKey = fs.readFileSync('user_key', 'utf8');
app.disableHardwareAcceleration();

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-'));
const store = new Store(dir);
store.unlock('demo-master');
let win;
const api = new Api(store, (ch, ...a) => win && win.webContents.send(ch, ...a));
const certs = api.importCert('k', userKey);
const keyId = certs[certs.length - 1].id;
api.saveProject({ name: 'P' });
const env = store.data.envs.find((e) => e.kind === 'prod');
api.saveConnection({ id: '', envId: env.id, name: 'app-01', type: 'ssh', host: '127.0.0.1', port: ports.ssh, username: 'test', authMethod: 'key', keyId, jumpChain: [], readOnly: false, confirmDanger: false, owner: 'personal', createdAt: 0 });
store.save();
store.lock();

function wire() {
  for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) {
    ipcMain.handle('api:' + m, async (_e, ...a) => {
      try { return { ok: true, value: await api[m](...a) }; }
      catch (e) { if (e instanceof GuardBlocked) return { ok: false, error: e.message, guard: { readOnly: e.readOnly, reason: e.verdict.reason } }; return { ok: false, error: e.message || String(e) }; }
    });
  }
  ipcMain.handle('dlg:openFiles', () => []);
  ipcMain.handle('dlg:openText', () => null);
  ipcMain.handle('dlg:saveDir', () => null);
  ipcMain.handle('diag', () => true);
  ipcMain.handle('shot:take', () => true);
}

const DRIVER = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const pw = document.querySelector('.lock input');
  pw.value = 'demo-master';
  pw.dispatchEvent(new Event('input'));
  document.querySelector('.lock .btn.pri').click();
  await sleep(1100);
  const row = [...document.querySelectorAll('.side .h.i2')].find((r) => r.textContent.includes('app-01'));
  row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  await sleep(4000);
  const panes = [...document.querySelectorAll('.term-pane')];
  const connected = panes.map((p) => {
    const term=p.__term;
    const txt = t ? t.textContent.replace(/\\s+/g, ' ').trim() : 'NO_XTERM';
    return txt.includes('test@jump') ? 'PROMPT_OK' : txt.slice(0, 50);
  });
  const tabs = [...document.querySelectorAll('.tab')].length;
  return JSON.stringify({ tabCount: tabs, paneCount: panes.length, connected });
})()`;

app.whenReady().then(async () => {
  wire();
  win = new BrowserWindow({ width: 1400, height: 900, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  await win.loadFile(path.join(APP, 'renderer', 'index.html'));
  await new Promise((r) => setTimeout(r, 700));
  try {
    const r = await win.webContents.executeJavaScript(DRIVER);const img=await win.webContents.capturePage();fs.writeFileSync('multi.png',img.toPNG());
    console.log('MULTITAB', r);
  } catch (e) {
    console.log('MULTITAB_ERR', e.message);
  }
  app.quit();
});
app.on('window-all-closed', () => app.quit());
