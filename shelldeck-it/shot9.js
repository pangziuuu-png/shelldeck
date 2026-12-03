// Screenshots for v0.7: collapsed sidebar + 1:2 split, new-table designer, Redis new key, Kafka topic menu + config.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api, GuardBlocked } = require(path.join(APP, 'main', 'api'));
const ports = JSON.parse(fs.readFileSync(path.join(__dirname, 'ports.json'), 'utf8'));
app.disableHardwareAcceleration();

const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 's9d-')));
store.unlock('demo-master');
let win;
const api = new Api(store, (ch, ...a) => win && win.webContents.send(ch, ...a));
api.saveProject({ name: 'liteaiss' });
const dev = store.data.envs.find((e) => e.kind === 'dev');
const base = { id: '', envId: dev.id, host: '127.0.0.1', jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0 };
const my = api.saveConnection({ ...base, name: '172.16.28.131-mysql', type: 'mysql', port: ports.mysql.port, username: ports.mysql.user, database: 'shop' }, '');
api.saveConnection({ ...base, name: '172.16.28.131-redis', type: 'redis', port: ports.redis, redis: { mode: 'standalone', db: 0 } }, 'redispw');
api.saveConnection({ ...base, name: 'kafka-dev', type: 'kafka', port: 19092, kafka: { sasl: 'none' } });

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
  fs.mkdirSync(path.join(__dirname, 'shots9'), { recursive: true });
  fs.writeFileSync(path.join(__dirname, 'shots9', name + '.png'), (await win.webContents.capturePage()).toPNG());
}
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>{const x=[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&x.textContent.includes(t));if(!x)throw new Error('missing '+sel+' '+t);return x};const ctx=(el)=>{const r=el.getBoundingClientRect();el.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:r.x+40,clientY:r.y+8}));};const typeIn=(el,v)=>{el.value=v;el.dispatchEvent(new Event('input',{bubbles:true}));};${code}})()`);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  const s = (await api.openSession(my.id)).sid;
  await api.sqlRun(s, 'DROP TABLE IF EXISTS t_alarm_rule', '172.16.28.131-mysql');
  api.closeAll();
  store.save(); store.lock();
  win = new BrowserWindow({ width: 1600, height: 960, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  win.webContents.on('console-message', (_e, level, msg, line, src) => { if (level >= 2) console.log('CONSOLE ' + msg + ' @' + src + ':' + line); });
  await win.loadFile(path.join(APP, 'renderer', 'index.html'));
  await wait(700);
  await js(`localStorage.clear();const pw=document.querySelector('.lock input');pw.value='demo-master';document.querySelector('.lock .btn.pri').click();await s(1500);
    q('.side .h.i2','mysql').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await s(2500);
    document.querySelector('.rail-collapse').click();await s(800);
    ctx(q('.sq-tree .n','shop'));await s(400);`);
  await shot('01-collapsed-menu');
  // New table dialog filled like the design.
  await js(`q('.ctxmenu div','新建表').click();await s(900);
    const m=document.querySelectorAll('.td-meta input');typeIn(m[0],'t_alarm_rule');typeIn(m[1],'告警规则');await s(200);
    const addRow=async(name,type,len,nn,def,cm)=>{q('.td-tool .btn','添加字段').click();await s(150);const rows=document.querySelectorAll('.td-cols tbody tr');const r=rows[rows.length-1];const ins=r.querySelectorAll('input.in');typeIn(ins[0],name);const sel=r.querySelector('select');sel.value=type;sel.dispatchEvent(new Event('change'));typeIn(ins[1],len);if(def)typeIn(ins[2],def);typeIn(ins[3],cm);if(nn){const c=r.querySelectorAll('input[type=checkbox]')[0];c.checked=true;c.dispatchEvent(new Event('change'));}await s(100);};
    await addRow('camera_id','VARCHAR','32',true,'','摄像头编号');
    await addRow('rule_type','VARCHAR','16',true,"'INTRUSION'",'规则类型');
    await addRow('threshold','DECIMAL','5,2',false,'0.80','置信度阈值');
    await addRow('enabled','TINYINT','1',true,'1','是否启用');
    q('.td-tool .btn','created_at').click();await s(300);
    q('.td-tabs span','索引').click();await s(200);q('.td-tool .btn','添加索引').click();await s(300);q('.td-tabs span','字段').click();await s(700);`);
  await shot('02-new-table');
  await js(`q('.td-dlg .btn.pri','创建表').click();await s(1500);`);
  await shot('03-table-created');
  // Redis new key
  await js(`document.querySelector('.rail-collapse').click();await s(500);q('.side .h.i2','redis').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await s(2500);
    for(let i=0;i<20&&![...document.querySelectorAll('.kq .btn')].some(b=>b.offsetParent&&b.textContent.includes('新建'));i++)await s(300);
    window.addEventListener('unhandledrejection',e=>{window.__err=String(e.reason&&e.reason.stack||e.reason)});
    q('.kq .btn','新建').click();await s(800);if(window.__err)throw new Error('STACK '+window.__err);
    for(let i=0;i<20&&!document.querySelector('.rk input');i++)await s(200);
    if(!document.querySelector('.rk input'))throw new Error('NODLG '+JSON.stringify([...document.querySelectorAll('.kq .btn')].map(b=>b.textContent+':'+!!b.offsetParent))+' masks='+document.querySelectorAll('.mask').length+' toast='+(document.querySelector('.toast')?.textContent||''));
    const k=document.querySelector('.rk input');typeIn(k,'liteaiss:camera:CAM-A3-017:status');
    q('.rk-seg span','Hash').click();await s(200);
    const fill=async(i,a,b)=>{let rows=document.querySelectorAll('.rk-tbl tr');if(!rows[i+1]){q('.rk .btn','添加字段').click();await s(100);rows=document.querySelectorAll('.rk-tbl tr');}const ins=rows[i+1].querySelectorAll('input');typeIn(ins[0],a);typeIn(ins[1],b);};
    await fill(0,'online','1');await fill(1,'last_seen','2026-11-24 11:58:02');await fill(2,'ip','10.20.5.17');
    q('.rk-seg span','1 天').click();await s(500);`);
  await shot('04-redis-new');
  await js(`q('.dlg .btn.pri','创建').click();await s(1500);`);
  await shot('05-redis-detail');
  // Kafka topic menu + alter config
  await js(`q('.side .h.i2','kafka').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await s(3000);
    ctx(q('.kf-side .h','park.alarm'));await s(400);`);
  await shot('06-kafka-menu');
  await js(`q('.ctxmenu div','修改配置').click();await s(1200);`);
  await shot('07-kafka-config');
  console.log('DONE');
  api.closeAll();
  app.quit();
});
app.on('window-all-closed', () => app.quit());
