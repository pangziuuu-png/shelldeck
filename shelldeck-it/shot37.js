// v0.21 project codes in the real UI:
//  1) start from pre-0.21 data (no codes) -> one-time "给项目设置编号" dialog with suggestions + duplicate check
//  2) new-project dialog: suggestion follows the name, typed code is uppercased and checked live, duplicate blocked
//  3) tree badge + search by code, project info (code locked after confirm; name/note editable)
//  4) import a pack whose code differs from a same-name local project -> warning, default "new project"
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api } = require(path.join(APP, 'main', 'api'));
const { buildPack, sealPack } = require(path.join(APP, 'main', 'pack'));
app.disableHardwareAcceleration();
// Old-format data file: projects without code fields (as written by v0.20).
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 's37-'));
{
  const s0 = new Store(dir); s0.unlock('demo-master');
  const a0 = new Api(s0, () => {});
  for (const n of ['liteaiss', '某区雪亮工程运维', '测试环境', '测试环境']) a0.saveProject({ name: n });
  const dev = s0.data.envs.find((e) => e.kind === 'dev');
  a0.saveConnection({ id: '', envId: dev.id, name: 'app-01', type: 'ssh', host: '10.1.1.1', port: 22, username: 'root', jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0 }, 'x');
  s0.save(); s0.lock();
  const raw = JSON.parse(fs.readFileSync(path.join(dir, 'data.json'), 'utf8'));
  for (const p of raw.projects) { delete p.code; delete p.codeConfirmed; delete p.createdAt; }
  fs.writeFileSync(path.join(dir, 'data.json'), JSON.stringify(raw));
}
const s = new Store(dir); s.unlock('demo-master');
let win;
const api = new Api(s, (ch, ...a) => win && !win.isDestroyed() && win.webContents.send(ch, ...a));
// A pack from "A": project 某市智慧园区, code YF-ZHYQ-2026-018 (B will have the same name with another code).
const packFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 's37pk-')), 'zhyq.sdpack');
{
  const sa = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 's37a-'))); sa.unlock('a-master-1');
  const aa = new Api(sa, () => {});
  aa.saveProject({ name: '某市智慧园区', code: 'YF-ZHYQ-2026-018' });
  const pa = sa.data.projects[0];
  const envs = sa.data.envs.filter((e) => e.projectId === pa.id);
  aa.saveConnection({ id: '', envId: envs[0].id, name: 'zhyq-app', type: 'ssh', host: '10.9.9.9', port: 22, username: 'root', jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0 }, 'pw');
  const pack = buildPack(sa.data, { get: (k, id) => sa.getSecret(k, id) }, { projectId: pa.id, envIds: envs.map((e) => e.id), certs: false, secrets: true, commands: false, exportedBy: 'A' });
  fs.writeFileSync(packFile, sealPack(pack, 'pack-pass-1'));
}
api.dialogs = { openPack: async () => packFile, pickDir: async () => null, showItem: async () => {}, openFiles: async () => [], saveFile: async () => null };
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) ipcMain.handle('api:' + m, async (_e, ...a) => { try { return { ok: true, value: await api[m](...a) }; } catch (e) { return { ok: false, error: e.message }; } });
for (const ch of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem', 'bg:read', 'bg:pick', 'bg:clear']) ipcMain.handle(ch, () => null);
const out = path.join(__dirname, 'shots37'); fs.mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function shot(n) { await wait(300); fs.writeFileSync(path.join(out, n + '.png'), (await win.webContents.capturePage()).toPNG()); }
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&(!t||x.textContent.includes(t)));const setv=(el,v)=>{el.value=v;el.dispatchEvent(new Event('input',{bubbles:true}))};${code}})()`).catch((e) => { console.log('JSERR ' + String(e).slice(0, 300)); return 'ERR'; });
const typeIn = async (sel, text) => { await js(`const el=document.querySelector(${JSON.stringify(sel)});el.focus();el.select&&el.select();`); for (const ch of text) { win.webContents.sendInputEvent({ type: 'char', keyCode: ch }); await wait(15); } await wait(400); };
app.whenReady().then(async () => {
  win = new BrowserWindow({ width: 1500, height: 920, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  win.webContents.on('console-message', (_e, l, m) => { if (l >= 2) console.log('CONSOLE ' + m.slice(0, 200)); });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(700);
  await js(`localStorage.clear();const pw=document.querySelector('.lock input');if(pw){pw.value='demo-master';document.querySelector('.lock .btn.pri').click();}await s(2200);`);
  const res = {};
  // 1) Upgrade dialog.
  res.backfilled = s.data.projects.map((p) => [p.name, p.code, p.codeConfirmed]);
  res.ccShown = await js(`return document.querySelector('.dlg-head')?.textContent`);
  res.ccRows = await js(`return [...document.querySelectorAll('.cc-row')].map(r=>r.innerText.replace(/\\n/g,' ')+' ['+r.querySelector('input').value+']')`);
  await shot('01-upgrade-dialog');
  // Make 3 and 4 collide -> button disabled, marks shown.
  await js(`const i=[...document.querySelectorAll('.cc-row input')];setv(i[2],'cshj');setv(i[3],'CSHJ');await s(200);`);
  res.ccDup = await js(`return [...document.querySelectorAll('.cc-row')].map(r=>r.lastChild.textContent)`);
  res.ccBtnDisabled = await js(`return q('.dlg-foot .btn','确认编号').disabled`);
  await shot('02-upgrade-duplicate');
  await js(`const i=[...document.querySelectorAll('.cc-row input')];setv(i[0],'LITE-01');setv(i[1],'XLGC-2510');setv(i[2],'CSHJ-A');setv(i[3],'CSHJ-B');await s(200);q('.dlg-foot .btn','确认编号').click();await s(900);`);
  res.afterConfirm = s.data.projects.map((p) => [p.code, p.codeConfirmed]);
  console.log('STEP1 ' + JSON.stringify(res));
  res.dialogClosed = await js(`return !document.querySelector('.cc')`);
  // Tree badges.
  await js(`[...document.querySelectorAll('.rail>.rb')].find(x=>x.title.startsWith('项目')).click();await s(400);`);
  res.treeBadges = await js(`return [...document.querySelectorAll('.side .grp .pj-code')].map(x=>x.textContent)`);
  // 2) New project dialog.
  await js(`document.querySelector('[title="新建项目"]').click();await s(500);`);
  res.newDlg = await js(`return document.querySelector('.dlg-head')?.textContent`);
  await typeIn('.pd input', '某市智慧园区');
  await wait(400);
  res.suggested = await js(`return document.querySelectorAll('.pd input')[1].value`);
  res.suggestHint = await js(`return document.querySelector('.pd-hint').textContent`);
  await shot('03-new-suggested');
  await typeIn('.pd input.mono', 'xlgc-2510');
  res.dupHint = await js(`return [document.querySelectorAll('.pd input')[1].value, document.querySelector('.pd-hint').textContent, document.querySelector('.pd-hint').className]`);
  await shot('04-new-duplicate');
  await js(`q('.dlg-foot .btn','创建').click();await s(500);`);
  res.blockedDup = await js(`return !!document.querySelector('.pd')`) && s.data.projects.length === 4;
  await typeIn('.pd input.mono', 'yf-zhyq-2026-018');
  res.okHint = await js(`return [document.querySelectorAll('.pd input')[1].value, document.querySelector('.pd-hint').textContent]`);
  await js(`setv(document.querySelectorAll('.pd input')[2],'甲方：某市城投');q('.dlg-foot .btn','创建').click();await s(900);`);
  res.created = s.data.projects.map((p) => [p.name, p.code, p.codeConfirmed, p.note ?? '']).slice(-1)[0];
  await shot('05-tree-with-codes');
  // 3) Search by code.
  await js(`const i=document.querySelector('.side-search-box input');setv(i,'018');await s(500);`);
  res.searchHits = await js(`return [...document.querySelectorAll('.side .grp .pj-code')].map(x=>x.textContent)`);
  res.searchMarked = await js(`return [...document.querySelectorAll('.side .pj-code mark')].map(x=>x.textContent)`);
  await shot('06-search-code');
  await js(`const i=document.querySelector('.side-search-box input');setv(i,'');await s(300);`);
  // Project info: open via the project page button.
  await js(`[...document.querySelectorAll('.side .grp')].find(g=>g.textContent.includes('某市智慧园区')).click();await s(700);q('.btn','项目信息').click();await s(500);`);
  res.infoLocked = await js(`return [document.querySelectorAll('.pd input')[1].disabled, document.querySelector('.pd-hint').textContent]`);
  res.pageCode = await js(`return document.querySelector('.pp-head .pj-code')?.textContent`);
  await shot('07-project-info');
  await js(`setv(document.querySelectorAll('.pd input')[0],'某市智慧园区（一期）');q('.dlg-foot .btn','保存').click();await s(800);`);
  res.renamed = s.data.projects.find((p) => p.code === 'YF-ZHYQ-2026-018')?.name;
  // Make a same-name project with a different code, then import A's pack.
  await api.saveProject({ id: s.data.projects.find((p) => p.code === 'YF-ZHYQ-2026-018').id, name: '某市智慧园区（一期）' });
  api.saveProject({ name: '某市智慧园区', code: 'SZYQ-2611' });
  await js(`location.reload();`); await wait(1200);
  await js(`const pw=document.querySelector('.lock input');if(pw){pw.value='demo-master';document.querySelector('.lock .btn.pri').click();await s(2000);}`);
  // Codes for YF-ZHYQ exist under another name -> import matches by code. Use a fresh code-less clash: rename ours.
  // 4) Import.
  await js(`[...document.querySelectorAll('.rail>.rb')].find(x=>x.title.startsWith('项目')).click();await s(300);`);
  await js(`const g=[...document.querySelectorAll('.side .grp')].find(g=>g.textContent.includes('某市智慧园区'));g.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:100,clientY:200}));await s(300);q('.ctxmenu .mi','导入项目包').click();await s(500);setv(document.querySelector('.mask input'),'pack-pass-1');q('.mask .btn.pri','打开').click();await s(1200);`);
  res.importMatch = await js(`return [document.querySelector('.pk-info, .pk-warn')?.textContent, document.querySelector('.pk-head select')?.selectedOptions[0]?.textContent]`);
  await shot('08-import-by-code');
  // Same name, different code: free the pack's code locally (delete that project), keep the SZYQ one.
  api.deleteProject(s.data.projects.find((p) => p.code === 'YF-ZHYQ-2026-018').id);
  await js(`location.reload();`); await wait(1200);
  await js(`const pw=document.querySelector('.lock input');if(pw){pw.value='demo-master';document.querySelector('.lock .btn.pri').click();await s(2000);}`);
  await js(`[...document.querySelectorAll('.rail>.rb')].find(x=>x.title.startsWith('项目')).click();await s(300);`);
  await js(`const g=[...document.querySelectorAll('.side .grp')].find(g=>g.textContent.includes('某市智慧园区'));g.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:100,clientY:200}));await s(300);q('.ctxmenu .mi','导入项目包').click();await s(500);setv(document.querySelector('.mask input'),'pack-pass-1');q('.mask .btn.pri','打开').click();await s(1200);`);
  res.conflict = await js(`return [document.querySelector('.pk-warn')?.textContent, document.querySelector('.pk-head select')?.selectedOptions[0]?.textContent]`);
  await shot('09-import-name-conflict');
  // Import as new: keeps the pack's code, name gets （导入）.
  await js(`q('.pk-foot .btn.pri').click();await s(1200);`);
  res.importedNew = s.data.projects.map((p) => [p.name, p.code, p.codeConfirmed]).filter(([n]) => n.startsWith('某市智慧园区'));
  console.log('RES ' + JSON.stringify(res, null, 1));
  console.log('DONE');
  api.closeAll(); app.quit();
});
app.on('window-all-closed', () => app.quit());
