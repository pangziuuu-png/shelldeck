// Launches the built Electron app with a seeded data dir pointing at the test
// servers, captures screenshots of each screen, and exits. Driven via a tiny
// preload-injected automation channel enabled by SD_SHOT.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');
const os = require('os');

const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api } = require(path.join(APP, 'main', 'api'));
const ports = JSON.parse(fs.readFileSync(path.join(__dirname, 'ports.json'), 'utf8'));
const userKey = fs.readFileSync(path.join(__dirname, 'user_key'), 'utf8');

// Seed a data dir the same way a user would, so the real UI reads it.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-shot-'));
const store = new Store(dir);
store.unlock('demo-master');
app.disableHardwareAcceleration();
let win;
const api = new Api(store, (ch, ...args) => win && win.webContents.send(ch, ...args));
const certs = api.importCert('prod-ca', userKey);
const keyId = certs[certs.length - 1].id;
// Give it a near-expiry cert row to show the warning banner.
store.data.certs.push({ id: 'c-exp', name: 'kafka-client.p12', kind: 'client-cert', subject: 'CN=kafka-admin', notAfter: new Date(Date.now() + 20 * 86400000).toISOString(), owner: 'personal', createdAt: Date.now() });
api.saveProject({ name: '某市智慧园区' });
const envs = store.data.envs;
const prod = envs.find((e) => e.kind === 'prod');
const jump = api.saveConnection({ id: '', envId: prod.id, name: 'jump-01', type: 'ssh', host: '127.0.0.1', port: ports.ssh, username: 'test', authMethod: 'key', keyId, jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0 });
api.saveConnection({ id: '', envId: prod.id, name: 'app-01', type: 'ssh', host: '127.0.0.1', port: ports.ssh, username: 'test', authMethod: 'key', keyId, jumpChain: [], readOnly: true, confirmDanger: true, owner: 'personal', createdAt: 0, lastUsedAt: Date.now() - 120000 });
api.saveConnection({ id: '', envId: prod.id, name: 'redis-cluster', type: 'redis', host: '127.0.0.1', port: ports.redis, username: '', jumpChain: [jump.id], readOnly: true, confirmDanger: true, owner: 'personal', createdAt: 0, lastUsedAt: Date.now() - 60000, redis: { mode: 'standalone', db: 0 } }, 'redispw');
api.saveConnection({ id: '', envId: prod.id, name: 'mysql-main', type: 'mysql', host: '127.0.0.1', port: ports.mysql.port, username: ports.mysql.user, database: 'shop', jumpChain: [jump.id], readOnly: true, confirmDanger: true, owner: 'personal', createdAt: 0, lastUsedAt: Date.now() - 300000 }, '');
api.saveConnection({ id: '', envId: prod.id, name: 'pg-gis', type: 'pg', host: '127.0.0.1', port: ports.pg, username: 'postgres', database: 'postgres', jumpChain: [jump.id], readOnly: true, confirmDanger: true, owner: 'personal', createdAt: 0 }, 'pg');
const testEnv = envs.find((e) => e.kind === 'test');
api.saveConnection({ id: '', envId: testEnv.id, name: 'redis-test', type: 'redis', host: '127.0.0.1', port: ports.redis, username: '', jumpChain: [], readOnly: false, confirmDanger: false, owner: 'personal', createdAt: 0, redis: { mode: 'standalone' } }, 'redispw');
store.save();
store.lock(); // show the lock screen; renderer unlocks via api:unlock

const shots = [];

// Expose the already-unlocked Api exactly like main.ts does.
function wireApi() {
  const { GuardBlocked } = require(path.join(APP, 'main', 'api'));
  const methods = Object.getOwnPropertyNames(Api.prototype).filter((m) => m !== 'constructor');
  for (const m of methods) {
    ipcMain.handle(`api:${m}`, async (_e, ...args) => {
      try {
        return { ok: true, value: await api[m](...args) };
      } catch (e) {
        if (e instanceof GuardBlocked) return { ok: false, error: e.message, guard: { readOnly: e.readOnly, reason: e.verdict.reason } };
        return { ok: false, error: e && e.message ? e.message : String(e) };
      }
    });
  }
  ipcMain.handle('dlg:openFiles', () => []);
  ipcMain.handle('dlg:openText', () => null);
  ipcMain.handle('dlg:saveDir', () => null);
}

app.whenReady().then(async () => {
  wireApi();
  win = new BrowserWindow({
    width: 1480, height: 920, show: true, backgroundColor: '#0f1115',
    webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true },
  });
  await win.loadFile(path.join(APP, 'renderer', 'index.html'));
  await new Promise((r) => setTimeout(r, 300));
  await win.webContents.executeJavaScript(`(${driver.toString()})()`).catch((e) => console.error('driver err', e));
  app.quit();
});

// Runs inside the renderer. Unlocks, then screenshots each screen.
async function driver() {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const paint = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
  const shoot = async (name) => { await paint(); await sleep(150); await window.__shot(name); };
  await sleep(500);
  // lock screen
  const pw = document.querySelector('.lock input');
  if (pw) {
    await shoot('01-lock');
    pw.value = 'demo-master';
    pw.dispatchEvent(new Event('input'));
    document.querySelector('.lock .btn.pri').click();
    await sleep(1200);
  }
  await sleep(900);
  window.__diag(document.getElementById('root').innerHTML.slice(0, 600));
  await shoot('02-home');
  // open redis
  const rows = [...document.querySelectorAll('.side .h.i2')];
  const redis = rows.find((r) => r.textContent.includes('redis-cluster'));
  if (redis) {
    redis.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await sleep(2500);
    await shoot('03-redis');
  }
  // open mysql and run a query
  const my = rows.find((r) => r.textContent.includes('mysql-main'));
  if (my) {
    my.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await sleep(2500);
    const ta = document.querySelector('.sql-pane textarea');
    if (ta) {
      ta.value = 'SELECT level, msg, at FROM t_alarm ORDER BY id;';
      ta.focus();
    }
    await sleep(500);
    await shoot('04-sql');
  }
  // cert panel
  document.querySelectorAll('.rail div')[2].click();
  await sleep(600);
  await shoot('05-certs');
  // command panel
  document.querySelectorAll('.rail div')[1].click();
  await sleep(500);
  await shoot('06-commands');
}

// Wire the capture bridge invoked by driver() via window.__shot.
ipcMain.handle('diag', (_e, s) => console.log('DIAG root=', s));
ipcMain.handle('shot:take', async (_e, name) => {
  win.focus();
  await win.webContents.capturePage(); // prime a paint frame
  await new Promise((r) => setTimeout(r, 250));
  const img = await win.webContents.capturePage();
  const file = path.join(__dirname, 'shots', `${name}.png`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, img.toPNG());
  shots.push(file);
  return true;
});

app.on('window-all-closed', () => {
  console.log('SHOTS', JSON.stringify(shots));
  app.quit();
});
