// Screenshots for Nacos: config edit with format check, publish diff + confirm, history, services.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api, GuardBlocked } = require(path.join(APP, 'main', 'api'));
app.disableHardwareAcceleration();

function nacos(method, p, form) {
  return new Promise((resolve, reject) => {
    const body = form ? new URLSearchParams(form).toString() : undefined;
    const rq = http.request({ host: '127.0.0.1', port: 8848, method, path: '/nacos' + p, headers: body ? { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) } : {} }, (res) => {
      let b = ''; res.on('data', (d) => (b += d)); res.on('end', () => resolve(b));
    });
    rq.on('error', reject); if (body) rq.write(body); rq.end();
  });
}

const YAML1 = `server:
  port: 8080
spring:
  kafka:
    bootstrap-servers: 10.20.1.31:9093
    consumer:
      group-id: alarm-service
      max-poll-records: 500
    listener:
      concurrency: 1
alarm:
  push:
    timeout-ms: 3000
    retry: 3
  dedup-window: 60s
`;
async function seed() {
  const tk = 'accessToken=' + JSON.parse(await nacos('POST', '/v1/auth/login', { username: 'nacos', password: 'nacos' })).accessToken;
  await nacos('POST', `/v1/console/namespaces?${tk}`, { customNamespaceId: 'park-prod', namespaceName: 'park-prod', namespaceDesc: 'prod' });
  await nacos('POST', `/v1/console/namespaces?${tk}`, { customNamespaceId: 'park-test', namespaceName: 'park-test', namespaceDesc: 'test' });
  const put = (dataId, content, type, tenant = 'park-prod') => nacos('POST', `/v1/cs/configs?${tk}`, { dataId, group: 'DEFAULT_GROUP', tenant, content, type });
  await put('alarm-service.yaml', YAML1.replace('retry: 3', 'retry: 2'), 'yaml');
  await put('alarm-service.yaml', YAML1, 'yaml');
  await put('alarm-service.yaml', YAML1.replace('500', '200'), 'yaml', 'park-test');
  await put('park-gateway.yaml', 'server:\n  port: 9000\n', 'yaml');
  await put('device-sync.yaml', 'sync:\n  interval: 30s\n', 'yaml');
  await put('common-datasource.yaml', 'spring:\n  datasource:\n    url: jdbc:mysql://10.20.1.51:3306/park\n', 'yaml');
  await put('common-redis.properties', 'redis.host=10.20.1.61\nredis.port=6379\n', 'properties');
  await put('feature-switch.json', '{"newAlarmUI":true,"smsNotify":false}', 'json');
  for (const [svc, ips] of [['alarm-service', ['10.20.2.11', '10.20.2.13', '10.20.2.14']], ['device-sync', ['10.20.2.21', '10.20.2.22']], ['park-gateway', ['10.20.2.31']]]) {
    for (const ip of ips) await nacos('POST', `/v1/ns/instance?${tk}`, { serviceName: svc, ip, port: '8080', namespaceId: 'park-prod', ephemeral: 'false', metadata: JSON.stringify({ version: '2.4.1', zone: 'A' }) });
  }
  await new Promise((r) => setTimeout(r, 1500));
}

const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 's5d-')));
store.unlock('demo-master');
let win;
const api = new Api(store, (ch, ...a) => win && win.webContents.send(ch, ...a));
api.saveProject({ name: '某市智慧园区' });
const prod = store.data.envs.find((e) => e.kind === 'prod');
api.saveConnection({ id: '', envId: prod.id, name: 'nacos-prod', type: 'nacos', host: '127.0.0.1', port: 8848, username: 'nacos', jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0, nacos: { contextPath: '/nacos' } }, 'nacos');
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
  fs.mkdirSync(path.join(__dirname, 'shots5'), { recursive: true });
  fs.writeFileSync(path.join(__dirname, 'shots5', name + '.png'), (await win.webContents.capturePage()).toPNG());
}
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>[...document.querySelectorAll(sel)].find(x=>x.textContent.includes(t));${code}})()`);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  await seed();
  win = new BrowserWindow({ width: 1480, height: 900, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  await win.loadFile(path.join(APP, 'renderer', 'index.html'));
  await wait(700);
  await js(`localStorage.clear();const pw=document.querySelector('.lock input');pw.value='demo-master';document.querySelector('.lock .btn.pri').click();await s(1500);
    const sr=q('.side .h.i2','nacos-prod');if(!sr)throw new Error('SIDE '+document.querySelector('.side')?.innerText.slice(0,300));sr.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await s(2500);
    const sel=document.querySelector('.nc-ns select');sel.value='park-prod';sel.dispatchEvent(new Event('change'));await s(1500);
    const it=q('.nc-it','alarm-service.yaml');if(!it)throw new Error('LIST '+JSON.stringify(document.querySelector('.nacos-pane')?.innerText.slice(0,600)));it.click();await s(1200);
    const ta=document.querySelector('.nc-ta');ta.value=ta.value.replace('max-poll-records: 500','max-poll-records: 200   # 降低单批处理量').replace('concurrency: 1','concurrency: 6   # 对齐 6 个分区');ta.dispatchEvent(new Event('input'));await s(800);`);
  await shot('01-edit');
  await js(`q('.kf-sub span','对比').click();await s(1200);`);
  await shot('02-diff');
  await js(`q('.nc-ef .btn','发布').click();await s(1200);`);
  await shot('03-publish-confirm');
  await js(`q('.dlg .btn','取消').click();await s(300);q('.nc-ef .btn','返回').click();await s(300);q('.nc-ef .btn','放弃').click();await s(500);
    q('.kf-sub span','历史').click();await s(1200);document.querySelectorAll('.nc-hl .nc-it')[0].click();await s(1200);`);
  await shot('04-history');
  await js(`q('.nc-modes span','服务').click();await s(2000);q('.nc-it','alarm-service').click();await s(1500);`);
  await shot('05-services');
  console.log('DONE');
  api.closeAll();
  app.quit();
});
app.on('window-all-closed', () => app.quit());
