// v0.16 tree groups + drag: automatic groups, 其他 group, drag between groups / envs / projects.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api } = require(path.join(APP, 'main', 'api'));
app.disableHardwareAcceleration();
const s = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 's26-'))); s.unlock('demo-master');
let win;
const api = new Api(s, (ch, ...a) => win && win.webContents.send(ch, ...a));
api.saveProject({ name: 'liteaiss' });
api.saveProject({ name: '某银行项目' });
const env = (p, k) => s.data.envs.find((e) => e.kind === k && s.data.projects.find((x) => x.id === e.projectId).name === p);
const mk = (e, name, type, port) => api.saveConnection({ id: '', envId: e.id, name, type, host: '172.16.28.131', port, username: 'root', jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0 });
mk(env('liteaiss', 'prod'), '172.16.28.54', 'ssh', 22);
const dev = env('liteaiss', 'dev');
mk(dev, '172.16.28.131-ssh', 'ssh', 22);
mk(dev, '172.16.28.131-redis', 'redis', 6379);
mk(dev, '172.16.28.131-mysql', 'mysql', 3306);
mk(dev, '172.16.28.131-es', 'es', 9200);
mk(dev, '172.16.28.131-redis-tls', 'redis', 6380);
api.consoleSave({ id: '', envId: dev.id, name: 'Nacos', url: 'http://{ip}:8848/nacos' });
api.consoleSave({ id: '', envId: env('liteaiss', 'test').id, name: 'Nacos', url: 'http://{ip}:8848/nacos' });
s.save(); s.lock();
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) ipcMain.handle('api:' + m, async (_e, ...a) => { try { return { ok: true, value: await api[m](...a) }; } catch (e) { return { ok: false, error: e.message }; } });
for (const c of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem']) ipcMain.handle(c, () => null);
async function shot(name) { fs.mkdirSync(path.join(__dirname, 'shots26'), { recursive: true }); fs.writeFileSync(path.join(__dirname, 'shots26', name + '.png'), (await win.webContents.capturePage()).toPNG()); }
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));${code}})()`).catch((e) => { console.log('JSERR ' + String(e).slice(0, 200)); return 'ERR'; });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** Tree as text lines (indent from class). */
const tree = () => js(`return [...document.querySelectorAll('.side .grp, .side .h')].map(el=>{const lvl=el.classList.contains('i3')?3:el.classList.contains('i2')?2:el.classList.contains('i1')?1:0;return '  '.repeat(lvl)+el.textContent.replace(/[▶✎⧉🗑🌐＋⇪]/g,'').trim();});`);
/**
 * Locators that walk the tree in document order, so "测试" means a specific project's 测试 row,
 * exactly like a user aiming at the row they see.
 */
const LOC = `
  const rows=()=>[...document.querySelectorAll('.side .grp, .side .h')];
  const txt=(el)=>el.textContent.replace(/[▾▸▶✎⧉🗑🌐＋⇪!]/g,'').replace(/\\d+$/,'').trim();
  const envRowEl=(p,e)=>{let inP=false;for(const el of rows()){const lvl=el.classList.contains('i1')?1:el.classList.contains('i2')||el.classList.contains('i3')?2:0;if(lvl===0)inP=txt(el)===p;else if(inP&&lvl===1&&el.classList.contains('grp')&&txt(el)===e)return el;}return null;};
  const envChildEl=(p,e,g)=>{const er=envRowEl(p,e);if(!er)return null;let after=false;for(const el of rows()){if(el===er){after=true;continue;}if(!after)continue;if(!el.classList.contains('i2')&&!el.classList.contains('i3'))return null;if(el.classList.contains('tg')&&txt(el)===g)return el;}return null;};`;
const envRow = (p, e) => `envRowEl(${JSON.stringify(p)},${JSON.stringify(e)})`;
const envChild = (p, e, g) => `envChildEl(${JSON.stringify(p)},${JSON.stringify(e)},${JSON.stringify(g)})`;
/**
 * Real HTML5 drag: dispatch dragstart on the row (the app sets its payload on a real DataTransfer),
 * wait for the redraw, then dragover/drop on the target with the same DataTransfer.
 * `rowAfter` optionally restricts the source row to the first match after that element.
 */
const drag = (rowText, target, rowAfter) => js(`${LOC}
  let row;
  if(${rowAfter ? 'true' : 'false'}){const a=${rowAfter || 'null'};let on=false;for(const el of rows()){if(el===a){on=true;continue;}if(on&&el.classList.contains('h')&&el.textContent.includes(${JSON.stringify(rowText)})){row=el;break;}}}
  else row=[...document.querySelectorAll('.side .h')].find(r=>r.textContent.includes(${JSON.stringify(rowText)}));
  if(!row) return 'NO ROW';
  const dt=new DataTransfer();
  row.dispatchEvent(new DragEvent('dragstart',{bubbles:true,cancelable:true,dataTransfer:dt}));
  await s(150);
  const tgt=${target};
  if(!tgt) return 'NO TARGET';
  tgt.dispatchEvent(new DragEvent('dragover',{bubbles:true,cancelable:true,dataTransfer:dt}));
  tgt.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:dt}));
  await s(700);
  return 'OK';`);
app.whenReady().then(async () => {
  win = new BrowserWindow({ width: 1300, height: 900, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  win.webContents.on('console-message', (_e, l, msg) => { if (l >= 2) console.log('CONSOLE ' + msg.slice(0, 200)); });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(700);
  await js(`localStorage.clear();const pw=document.querySelector('.lock input');pw.value='demo-master';document.querySelector('.lock .btn.pri').click();await s(1800);`);
  const res = {};
  res.initial = await tree();
  await shot('01-grouped');
  // While dragging, empty groups (like 其他) appear as drop targets.
  res.duringDragShowsOther = await js(`const row=[...document.querySelectorAll('.side .h')].find(r=>r.textContent.includes('redis-tls'));const dt=new DataTransfer();row.dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer:dt}));await s(150);const n=[...document.querySelectorAll('.side .grp.tg-empty')].map(x=>x.textContent.trim());row.dispatchEvent(new DragEvent('dragend',{bubbles:true,dataTransfer:dt}));await s(150);return n;`);
  // 1) Same env (开发), cache -> 其他: drop on 开发's own 其他 header.
  res.d1 = await drag('172.16.28.131-redis-tls', envChild('liteaiss', '开发', '其他'));
  res.afterToOther = s.data.connections.find((c) => c.name === '172.16.28.131-redis-tls').group;
  // 2) 开发 -> 测试 (drop on the 测试 env row: keeps its group).
  res.d2 = await drag('172.16.28.131-redis', envRow('liteaiss', '测试'));
  const r2 = s.data.connections.find((c) => c.name === '172.16.28.131-redis');
  res.afterToTest = { env: s.data.envs.find((e) => e.id === r2.envId).name, group: r2.group, readOnly: r2.readOnly };
  // 3) Another project's production -> read-only on.
  res.d3 = await drag('172.16.28.131-mysql', envRow('某银行项目', '生产'));
  const r3 = s.data.connections.find((c) => c.name === '172.16.28.131-mysql');
  res.afterToProd = { project: s.data.projects.find((p) => p.id === s.data.envs.find((e) => e.id === r3.envId).projectId).name, env: s.data.envs.find((e) => e.id === r3.envId).name, readOnly: r3.readOnly };
  res.toast = await js(`return [...document.querySelectorAll('.toast')].map(t=>t.textContent).pop();`);
  // 4) The 开发 Nacos console dragged into 开发's 其他 group.
  res.d4 = await drag('Nacos', envChild('liteaiss', '开发', '其他'), envChild('liteaiss', '开发', '控制台'));
  res.consoleGroup = s.data.consoles.find((c) => c.envId === dev.id).group;
  // 5) Drag back from 其他 onto 开发's 缓存: override cleared (back to automatic).
  res.d5 = await drag('172.16.28.131-redis-tls', envChild('liteaiss', '开发', '缓存'));
  res.backToAuto = s.data.connections.find((c) => c.name === '172.16.28.131-redis-tls').group;
  // Collapse a group: state is remembered across a redraw.
  await js(`[...document.querySelectorAll('.side .grp.tg')].find(x=>x.textContent.includes('服务器')).click();await s(200);`);
  res.final = await tree();
  await shot('02-after-moves');
  console.log('RES ' + JSON.stringify(res, null, 1));
  console.log('DONE');
  api.closeAll(); app.quit();
});
app.on('window-all-closed', () => app.quit());
