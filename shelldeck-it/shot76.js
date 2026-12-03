// 新建连接: 项目 dropdown + 环境 buttons (design v41 方案 A, 2026-12-02).
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api } = require(path.join(APP, 'main', 'api'));
app.disableHardwareAcceleration();
setTimeout(() => { console.log('TIMEOUT'); app.exit(1); }, 150000);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 's76-'));
const s = new Store(tmp); s.unlock('demo-master');
let win;
const a = new Api(s, (ch, ...x) => win && !win.isDestroyed() && win.webContents.send(ch, ...x));
a.saveProject({ name: '保定交警', code: 'XM202502039' });
a.saveProject({ name: '雄安园区', code: 'XA-2026-001' });
a.saveProject({ name: 'liteaiss', code: 'LITEAISS' });
const envOf = (pn, kind) => s.data.envs.find((e) => e.kind === kind && e.projectId === s.data.projects.find((p) => p.name === pn).id);
for (let i = 0; i < 6; i++) a.saveConnection({ id: '', envId: envOf('保定交警', 'test').id, name: 't' + i, type: 'ssh', host: '10.0.0.' + i, port: 22, username: 'root', jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0 });
for (let i = 0; i < 2; i++) a.saveConnection({ id: '', envId: envOf('保定交警', 'prod').id, name: 'p' + i, type: 'ssh', host: '10.1.0.' + i, port: 22, username: 'root', jumpChain: [], readOnly: true, confirmDanger: true, owner: 'personal', createdAt: 0 });
s.save(); s.lock();
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) ipcMain.handle('api:' + m, async (_e, ...x) => {
  try { return { ok: true, value: await a[m](...x) }; } catch (e) { return { ok: false, error: e.message }; }
});
for (const ch of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem', 'bg:read', 'bg:pick', 'bg:clear', 'update:info', 'update:busy', 'update:check', 'sys:idle']) ipcMain.handle(ch, () => 0);
for (const m of ['status', 'login', 'logout', 'overview', 'localState', 'share', 'download', 'preview', 'sync', 'detach']) ipcMain.handle('team:' + m, () => ({ ok: true, value: { loggedIn: false } }));
const out = path.join(__dirname, 'shots76'); fs.mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = [];
const ok = (n, c, d) => { checks.push(!!c); console.log((c ? 'PASS ' : 'FAIL ') + n + (c ? '' : '  ' + String(JSON.stringify(d)).slice(0, 400))); };
const shot = async (n) => { await wait(400); fs.writeFileSync(path.join(out, n + '.png'), (await win.webContents.capturePage()).toPNG()); };
const ST = `const m=[...document.querySelectorAll('.mask')].pop();const st=()=>m&&({proj:m.querySelector('.cf-proj .cf-pn')?.textContent,code:m.querySelector('.cf-proj .cf-code')?.textContent,
  envs:[...m.querySelectorAll('.cf-env')].map(b=>b.textContent+(b.classList.contains('on')?'*':'')),note:m.querySelector('.cf-note')?.textContent||'',
  ro:[...m.querySelectorAll('.cf-card')].find(c=>c.textContent.includes('只读'))?.querySelector('input').checked});`;

app.whenReady().then(async () => {
  win = new BrowserWindow({ width: 1440, height: 900, show: true, webPreferences: { preload: path.join(APP, 'main', 'preload.js'), contextIsolation: true, sandbox: true } });
  win.webContents.on('console-message', (_e, l, m) => { if (l >= 2) console.log('CONSOLE ' + m.slice(0, 250)); });
  await win.webContents.session.clearStorageData({ storages: ['localstorage'] });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(800);
  const js = (c) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));${c}})()`).catch((e) => 'JSERR ' + e);
  await js(`const p=document.querySelector('#lkPw');p.value='demo-master';p.dispatchEvent(new Event('input'));document.querySelector('.lock .btn.pri').click();await s(2200);`);
  // From the project page of 保定交警 / 测试: preselected.
  await js(`[...document.querySelectorAll('.rail .rb')].find(b=>b.title.startsWith('项目')).click();await s(500);
    [...document.querySelectorAll('.side .grp')].find(g=>g.querySelector('.pj-nm')?.textContent==='保定交警').click();await s(700);
    [...document.querySelectorAll('.pane.on button')].find(b=>b.textContent.includes('新建连接')).click();await s(800);`);
  let d = await js(`${ST}return st();`);
  console.log('A', JSON.stringify(d));
  ok('preselected project 保定交警 with code', d && d.proj === '保定交警' && d.code === 'XM202502039', d);
  ok('three env buttons with counts 生产2 测试6 开发0', d && d.envs.join('|').replace(/\*/g, '') === '生产2|测试6|开发0', d && d.envs);
  ok('one env selected', d && d.envs.filter((x) => x.endsWith('*')).length === 1, d && d.envs);
  await shot('1-new');
  // Pick 生产: 只读 turns on, red note.
  await js(`${ST}m.querySelectorAll('.cf-env')[0].click();await s(300);`);
  d = await js(`${ST}return st();`);
  ok('生产: 只读 on + red note', d && d.envs[0].endsWith('*') && d.ro === true && /生产环境/.test(d.note), d);
  await shot('2-prod');
  // Open the project popover and search.
  await js(`${ST}m.querySelector('.cf-proj').click();await s(300);`);
  d = await js(`const m=[...document.querySelectorAll('.mask')].pop();return {secs:[...m.querySelectorAll('.cf-sec')].map(x=>x.textContent),items:[...m.querySelectorAll('.cf-items .cf-it')].map(x=>x.textContent),nw:!!m.querySelector('.cf-new .cf-it')}`);
  ok('popover: 我的项目 group, 3 projects, ＋新建项目', d && d.secs.includes('我的项目') && d.items.length === 3 && d.nw, d);
  await shot('3-pop');
  await js(`const m=[...document.querySelectorAll('.mask')].pop();const q=m.querySelector('.cf-srch');q.value='xa-2026';q.dispatchEvent(new Event('input'));await s(200);`);
  d = await js(`const m=[...document.querySelectorAll('.mask')].pop();return [...m.querySelectorAll('.cf-items .cf-it')].map(x=>x.textContent)`);
  ok('search by code finds 雄安园区', Array.isArray(d) && d.length === 1 && d[0].includes('雄安园区'), d);
  await shot('4-search');
  await js(`const m=[...document.querySelectorAll('.mask')].pop();m.querySelector('.cf-items .cf-it').click();await s(300);`);
  d = await js(`${ST}return st();`);
  ok('switched to 雄安园区, env kind kept (生产)', d && d.proj === '雄安园区' && d.envs[0] === '生产0*', d);
  // ＋ 新建项目 from inside the dialog.
  await js(`${ST}m.querySelector('.cf-proj').click();await s(300);m.querySelector('.cf-new .cf-it').click();await s(600);
    const pm=[...document.querySelectorAll('.mask')].pop();const n=pm.querySelector('input');n.value='新项目X';n.dispatchEvent(new Event('input'));await s(600);`);
  await shot('5-newproj');
  await js(`const pm=[...document.querySelectorAll('.mask')].pop();pm.querySelector('.btn.pri').click();await s(1200);`);
  d = await js(`${ST}return {masks:document.querySelectorAll('.mask').length, ...st()};`);
  ok('new project created and picked, still in 新建连接', d && d.masks === 1 && d.proj === '新项目X', d);
  // Fill and save into 新项目X / 测试.
  await js(`${ST}const b=[...m.querySelectorAll('.cf-env')].find(x=>x.textContent.startsWith('测试'));b.click();await s(200);
    const set=(ph,v)=>{const i=[...m.querySelectorAll('input')].find(x=>x.placeholder.startsWith(ph));i.value=v;i.dispatchEvent(new Event('input'));};
    set('如 172','nx-01');set('IP 或域名','127.0.0.1');
    [...m.querySelectorAll('button')].find(b=>b.textContent.trim()==='保存并打开').click();await s(1200);`);
  const nx = s.data.connections.find((c) => c.name === 'nx-01');
  const nxEnv = nx && s.data.envs.find((e) => e.id === nx.envId);
  ok('saved into 新项目X / 测试', nxEnv && nxEnv.kind === 'test' && s.data.projects.find((p) => p.id === nxEnv.projectId)?.name === '新项目X', nxEnv);
  await js(`document.querySelectorAll('.mask .btn').forEach(b=>b.textContent.trim()==='取消'&&b.click());await s(300);`);
  // Home 新建连接: last env remembered.
  const last = await js(`return localStorage.getItem('sd.conn.lastEnv')`);
  ok('last env remembered', last === nx.envId, last);
  // Edit p0 (保定交警/生产) → move to liteaiss/开发.
  await js(`[...document.querySelectorAll('.tabs .tab')].find(t=>t.textContent.includes('项目'))?.click();await s(500);
    [...document.querySelectorAll('.side .grp')].find(g=>g.querySelector('.pj-nm')?.textContent==='保定交警').click();await s(700);
    let c2;for(let i=0;i<20&&!c2;i++){c2=[...document.querySelectorAll('.pp-card')].find(x=>x.offsetParent&&x.textContent.includes('p0'));if(!c2)await s(150);}
    c2.querySelector('[title=编辑]').click();await s(800);`);
  d = await js(`${ST}return st();`);
  ok('edit: project/env shown and changeable', d && d.proj === '保定交警' && d.envs[0] === '生产1*', d);
  await js(`${ST}m.querySelector('.cf-proj').click();await s(300);[...m.querySelectorAll('.cf-items .cf-it')].find(x=>x.textContent.includes('liteaiss')).click();await s(300);
    [...m.querySelectorAll('.cf-env')].find(x=>x.textContent.startsWith('开发')).click();await s(300);`);
  d = await js(`${ST}return st();`);
  ok('edit: move note shown', d && /保存后移动到「liteaiss · 开发」/.test(d.note), d);
  await shot('6-edit-move');
  await js(`${ST}[...m.querySelectorAll('button')].find(b=>b.textContent.trim()==='保存').click();await s(1000);`);
  const p0 = s.data.connections.find((c) => c.name === 'p0');
  const p0e = s.data.envs.find((e) => e.id === p0.envId);
  ok('edit saved: p0 moved to liteaiss/开发, read-only kept', p0e.kind === 'dev' && s.data.projects.find((p) => p.id === p0e.projectId).name === 'liteaiss' && p0.readOnly === true, { p0e, ro: p0.readOnly });
  console.log(`DONE ${checks.filter(Boolean).length}/${checks.length}`);
  app.exit(0);
});
