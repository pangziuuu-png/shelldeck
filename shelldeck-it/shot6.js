// Screenshots for ES and ZK against the local servers.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api, GuardBlocked } = require(path.join(APP, 'main', 'api'));
const zookeeper = require(path.join(__dirname, '..', 'shelldeck', 'node_modules', 'node-zookeeper-client'));
const ES_PW = fs.readFileSync('C:/temp/mw/es.pw', 'utf8').trim();
app.disableHardwareAcceleration();

function es(method, p, body) {
  return new Promise((resolve, reject) => {
    const rq = http.request({ host: '127.0.0.1', port: 19200, method, path: p, auth: `elastic:${ES_PW}`, headers: body ? { 'Content-Type': p.includes('_bulk') ? 'application/x-ndjson' : 'application/json', 'Content-Length': Buffer.byteLength(body) } : {} }, (res) => {
      let b = ''; res.on('data', (d) => (b += d)); res.on('end', () => resolve(b));
    });
    rq.on('error', reject); if (body) rq.write(body); rq.end();
  });
}
async function seedEs() {
  const devs = ['CAM-A3-017', 'GATE-N2-004', 'CAM-A3-021', 'CAM-B1-102', 'NVR-02'];
  const msgs = ['离线超过 300s', '闸机通讯中断', '视频流丢失', '硬盘 3 异常'];
  for (const [name, n, rep] of [['park-alarm-2026.11', 1200, 1], ['park-alarm-2026.10', 1800, 0], ['park-access-log-2026.11.23', 900, 1], ['park-access-log-2026.11.22', 1100, 0], ['device-info', 300, 0]]) {
    await es('DELETE', `/${name}`);
    await es('PUT', `/${name}`, JSON.stringify({ settings: { number_of_shards: 1, number_of_replicas: rep }, mappings: { properties: { '@timestamp': { type: 'date' }, device_id: { type: 'keyword' }, level: { type: 'keyword' }, msg: { type: 'text' } } } }));
    let bulk = '';
    for (let i = 0; i < n; i++) bulk += '{"index":{}}\n' + JSON.stringify({ '@timestamp': Date.now() - i * 37000, device_id: devs[i % 5], level: i % 4 ? 'WARN' : 'CRITICAL', msg: msgs[i % 4] }) + '\n';
    await es('POST', `/${name}/_bulk?refresh=true`, bulk);
  }
  await es('POST', '/_aliases', JSON.stringify({ actions: [{ add: { index: 'park-alarm-2026.11', alias: 'park-alarm' } }, { add: { index: 'device-info', alias: 'device' } }] }));
  await es('POST', '/park-access-log-2026.11.22/_close');
}
async function seedZk() {
  const c = zookeeper.createClient('127.0.0.1:12181');
  await new Promise((r) => { c.once('connected', r); c.connect(); });
  const mk = (p, d = '') => new Promise((r) => c.mkdirp(p, Buffer.from(d), () => r()));
  const set = (p, d) => new Promise((r) => c.setData(p, Buffer.from(d), -1, () => r()));
  const eph = (p) => new Promise((r) => c.create(p, Buffer.alloc(0), zookeeper.CreateMode.EPHEMERAL, () => r()));
  await mk('/config/alarm-service');
  await set('/config/alarm-service', JSON.stringify({ kafka: { bootstrap: '10.20.1.31:9093,10.20.1.32:9093', topic: 'park.alarm', group: 'alarm-service', concurrency: 4 }, es: { index: 'park-alarm', bulk: 500 }, offlineSeconds: 300, notify: { sms: true, webhook: 'http://10.20.3.5/hook' } }));
  for (let i = 0; i < 16; i++) await set('/config/alarm-service', JSON.stringify({ kafka: { bootstrap: '10.20.1.31:9093,10.20.1.32:9093', topic: 'park.alarm', group: 'alarm-service', concurrency: 4 }, es: { index: 'park-alarm', bulk: 500 }, offlineSeconds: 300, notify: { sms: true, webhook: 'http://10.20.3.5/hook' } }, null, 0));
  await mk('/config/device-sync', 'interval=30s');
  await mk('/config/gateway', '{"port":9000}');
  await mk('/dubbo/com.park.AlarmService/providers');
  await mk('/dubbo/com.park.AlarmService/consumers');
  await mk('/dubbo/com.park.AlarmService/configurators');
  await mk('/dubbo/com.park.DeviceService/providers');
  for (const ip of ['10.20.2.11', '10.20.2.13', '10.20.2.14']) await eph(`/dubbo/com.park.AlarmService/providers/${encodeURIComponent(`dubbo://${ip}:20880/com.park.AlarmService?anyhost=true&application=alarm-service&version=2.4.1`)}`);
  await mk('/kafka/brokers/ids');
  await mk('/locks/report-job');
  await mk('/hbase');
  return c; // keep the session so ephemeral nodes stay while screenshots run
}

const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 's6d-')));
store.unlock('demo-master');
let win;
const api = new Api(store, (ch, ...a) => win && win.webContents.send(ch, ...a));
api.saveProject({ name: '某市智慧园区' });
const prod = store.data.envs.find((e) => e.kind === 'prod');
api.saveConnection({ id: '', envId: prod.id, name: 'es-prod', type: 'es', host: '127.0.0.1', port: 19200, username: 'elastic', jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0, es: { auth: 'basic' } }, ES_PW);
api.saveConnection({ id: '', envId: prod.id, name: 'zk-prod', type: 'zk', host: '127.0.0.1', port: 12181, jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0, zk: {} });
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
  fs.mkdirSync(path.join(__dirname, 'shots6'), { recursive: true });
  fs.writeFileSync(path.join(__dirname, 'shots6', name + '.png'), (await win.webContents.capturePage()).toPNG());
}
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>{const x=[...document.querySelectorAll(sel)].find(x=>x.textContent.includes(t));if(!x)throw new Error('missing '+sel+' '+t);return x};${code}})()`);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  await seedEs();
  const zkc = await seedZk();
  win = new BrowserWindow({ width: 1600, height: 960, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  await win.loadFile(path.join(APP, 'renderer', 'index.html'));
  await wait(700);
  await js(`localStorage.clear();const pw=document.querySelector('.lock input');pw.value='demo-master';document.querySelector('.lock .btn.pri').click();await s(1500);
    q('.side .h.i2','es-prod').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await s(3000);
    const f=document.querySelector('.es-filter');f.value='park-*';f.dispatchEvent(new Event('input'));await s(400);
    q('.es-pane tr','park-alarm-2026.11').click();await s(800);
    const ed=document.querySelector('.es-ed');ed.value=JSON.stringify({size:20,query:{bool:{filter:[{term:{level:'CRITICAL'}},{range:{'@timestamp':{gte:'now-1h'}}}]}},sort:[{'@timestamp':'desc'}]},null,2);
    document.querySelector('.es-path, .es-qbar input').value='park-alarm/_search';
    q('.es-qbar .btn','执行').click();await s(1500);`);
  await shot('01-es');
  await js(`q('.es-pane .kf-sub span','分片').click();await s(1200);`);
  await shot('02-es-shards');
  await js(`q('.dlg .btn','取消')?.click?.();`).catch(() => undefined);
  // Danger confirmation for _delete_by_query
  await js(`q('.es-pane .kf-sub span','索引').click();await s(300);document.querySelector('.es-qbar select').value='POST';document.querySelector('.es-qbar input').value='park-alarm-2026.10/_delete_by_query';
    document.querySelector('.es-ed').value='{"query":{"range":{"@timestamp":{"lt":"now-30d"}}}}';q('.es-qbar .btn','执行').click();await s(1000);`);
  await shot('03-es-danger');
  await js(`q('.dlg .btn','取消').click();await s(300);
    [...document.querySelectorAll('.tab')].find(t=>t.textContent.includes('es-prod')).dispatchEvent(new MouseEvent('mousedown',{bubbles:true}));
    q('.side .h.i2','zk-prod').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await s(3000);
    q('.zk-n','dubbo').click();await s(300);q('.zk-n','dubbo').querySelector('.zk-tw').click();await s(600);
    q('.zk-n','com.park.AlarmService').querySelector('.zk-tw').click();await s(600);
    q('.zk-n','providers').querySelector('.zk-tw').click();await s(600);
    q('.zk-n','config').querySelector('.zk-tw').click();await s(600);
    q('.zk-n','alarm-service').click();await s(1200);
    q('.zk-right .fw span','mntr').click();await s(1000);`);
  await shot('04-zk');
  await js(`q('.zk-n','providers').click();await s(1000);q('.zk-pane .kf-sub span','子节点').click();await s(800);`);
  await shot('05-zk-dubbo');
  console.log('DONE');
  zkc.close();
  api.closeAll();
  app.quit();
});
app.on('window-all-closed', () => app.quit());
