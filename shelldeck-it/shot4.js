// Screenshots for Kafka: overview, group lag, message browser, reset preview.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api, GuardBlocked } = require(path.join(APP, 'main', 'api'));
const { Kafka, logLevel } = require(path.join(__dirname, '..', 'shelldeck', 'node_modules', 'kafkajs'));
const KPORT = 19092;
app.disableHardwareAcceleration();

const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 's4d-')));
store.unlock('demo-master');
let win;
const api = new Api(store, (ch, ...a) => win && win.webContents.send(ch, ...a));
api.saveProject({ name: '某市智慧园区' });
const prod = store.data.envs.find((e) => e.kind === 'prod');
api.saveConnection({ id: '', envId: prod.id, name: 'kafka-prod', type: 'kafka', host: '127.0.0.1', port: KPORT, jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0, kafka: { sasl: 'none' } });
store.save(); store.lock();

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
  fs.mkdirSync(path.join(__dirname, 'shots4'), { recursive: true });
  fs.writeFileSync(path.join(__dirname, 'shots4', name + '.png'), (await win.webContents.capturePage()).toPNG());
}
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));${code}})()`);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function seed() {
  const k = new Kafka({ clientId: 'seed', brokers: [`127.0.0.1:${KPORT}`], logLevel: logLevel.NOTHING });
  const adm = k.admin(); await adm.connect();
  const have = await adm.listTopics();
  const topics = [['park.alarm', 6], ['park.device.event', 12], ['park.access.log', 12]];
  const fresh = topics.filter(([t]) => !have.includes(t));
  if (fresh.length) await adm.createTopics({ topics: fresh.map(([t, n]) => ({ topic: t, numPartitions: n, replicationFactor: 1 })), waitForLeaders: true });
  const p = k.producer(); await p.connect();
  const devs = ['CAM-A3-017', 'GATE-N2-004', 'CAM-B1-102', 'NVR-02', 'CAM-A3-021'];
  const msgs = [];
  for (let i = 0; i < 1800; i++) {
    const part = i % 6 === 2 || i % 4 === 0 ? 2 : i % 6;
    msgs.push({ partition: part, key: devs[i % 5], value: JSON.stringify({ deviceId: devs[i % 5], level: i % 7 ? 'WARN' : 'CRITICAL', msg: i % 2 ? '离线超过 300s' : '视频流丢失', ts: Date.now() - (1800 - i) * 1000 }), headers: { source: 'park-gateway' } });
  }
  for (let i = 0; i < msgs.length; i += 300) await p.send({ topic: 'park.alarm', messages: msgs.slice(i, i + 300) });
  await p.send({ topic: 'park.device.event', messages: Array.from({ length: 120 }, (_, i) => ({ value: `{"dev":${i}}` })) });
  await p.disconnect();
  const ends = await adm.fetchTopicOffsets('park.alarm');
  await adm.setOffsets({ groupId: 'alarm-service', topic: 'park.alarm', partitions: ends.map((e) => ({ partition: e.partition, offset: String(Math.max(0, Number(e.high) - (e.partition === 2 ? 980 : 25 + e.partition * 7))) })) });
  for (const g of ['device-sync', 'log-to-es', 'report-job']) {
    await adm.setOffsets({ groupId: g, topic: 'park.device.event', partitions: [{ partition: 0, offset: '0' }] }).catch(() => undefined);
  }
  await adm.disconnect();
}

app.whenReady().then(async () => {
  await seed();
  win = new BrowserWindow({ width: 1480, height: 900, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  await win.loadFile(path.join(APP, 'renderer', 'index.html'));
  await wait(700);
  await js(`localStorage.clear();const pw=document.querySelector('.lock input');pw.value='demo-master';document.querySelector('.lock .btn.pri').click();await s(1500);
    const row=[...document.querySelectorAll('.side .h.i2')].find(r=>r.textContent.includes('kafka-prod'));row.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await s(3000);`);
  await shot('01-overview');
  await js(`[...document.querySelectorAll('.kf-side .h')].find(r=>r.textContent.includes('alarm-service')).click();await s(2500);`);
  await wait(5500);
  await shot('02-group-lag');
  await js(`const tip=[...document.querySelectorAll('.kf-tip .b')].pop();
    if(tip)tip.click();else{[...document.querySelectorAll('.kf-side .h')].find(r=>r.textContent.includes('park.alarm')).click();await s(800);[...document.querySelectorAll('.kf-sub span')].find(x=>x.textContent.includes('消息')).click();}
    await s(2500);`);
  await shot('03-messages');
  await js(`[...document.querySelectorAll('.kf-side .h')].find(r=>r.textContent.includes('alarm-service')).click();await s(2500);
    [...document.querySelectorAll('.ghd .btn')].find(b=>b.textContent.includes('重置')).click();await s(800);
    [...document.querySelectorAll('.dlg .btn')].find(b=>b.textContent.includes('预览')).click();await s(1500);`);
  await shot('04-reset-preview');
  console.log('DONE');
  api.closeAll();
  app.quit();
});
app.on('window-all-closed', () => app.quit());
