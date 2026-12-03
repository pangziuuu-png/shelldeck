// 新建连接 dialog to the reference design (2026-12-01), keeping 不保存密码 and our extra fields.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api } = require(path.join(APP, 'main', 'api'));
app.disableHardwareAcceleration();
setTimeout(() => { console.log('TIMEOUT'); app.exit(1); }, 150000);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 's73-'));
const s = new Store(tmp); s.unlock('demo-master');
let win;
const a = new Api(s, (ch, ...x) => win && !win.isDestroyed() && win.webContents.send(ch, ...x));
a.saveProject({ name: 'liteaiss', code: 'LITEAISS' });
s.save(); s.lock();
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) ipcMain.handle('api:' + m, async (_e, ...x) => {
  try { return { ok: true, value: await a[m](...x) }; } catch (e) {
    if (e.constructor.name === 'NeedPassword') return { ok: false, error: e.message, needPassword: true };
    return { ok: false, error: e.message };
  }
});
for (const ch of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem', 'bg:read', 'bg:pick', 'bg:clear', 'update:info', 'update:busy', 'update:check', 'sys:idle']) ipcMain.handle(ch, () => 0);
for (const m of ['status', 'login', 'logout', 'overview', 'localState', 'share', 'download', 'preview', 'sync', 'detach']) ipcMain.handle('team:' + m, () => ({ ok: true, value: { loggedIn: false } }));
const out = path.join(__dirname, 'shots73'); fs.mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = [];
const ok = (n, c, d) => { checks.push(!!c); console.log((c ? 'PASS ' : 'FAIL ') + n + (c ? '' : '  ' + String(JSON.stringify(d)).slice(0, 400))); };
const shot = async (n) => { await wait(400); fs.writeFileSync(path.join(out, n + '.png'), (await win.webContents.capturePage()).toPNG()); };

app.whenReady().then(async () => {
  win = new BrowserWindow({ width: 1440, height: 900, show: true, webPreferences: { preload: path.join(APP, 'main', 'preload.js'), contextIsolation: true, sandbox: true } });
  win.webContents.on('console-message', (_e, l, m) => { if (l >= 2) console.log('CONSOLE ' + m.slice(0, 250)); });
  await win.webContents.session.clearStorageData({ storages: ['localstorage'] });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(800);
  const js = (c) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));${c}})()`).catch((e) => 'JSERR ' + e);
  await js(`const p=document.querySelector('#lkPw');p.value='demo-master';p.dispatchEvent(new Event('input'));document.querySelector('.lock .btn.pri').click();await s(2200);`);
  // Open 新建连接 from the project page.
  await js(`[...document.querySelectorAll('.rail .rb')].find(b=>b.title.startsWith('项目')).click();await s(500);
    [...document.querySelectorAll('.side .grp')].find(g=>g.querySelector('.pj-nm')?.textContent==='liteaiss').click();await s(700);
    [...document.querySelectorAll('.pane.on button')].find(b=>b.textContent.includes('新建连接')).click();await s(800);`);
  const d = await js(`const m=document.querySelector('.mask');if(!m)return null;return {
    title:m.querySelector('.dlg-head, h3, .t')?.textContent?.trim(),
    labels:[...m.querySelectorAll('.cf-fl')].map(x=>x.textContent.trim()),
    selects:m.querySelectorAll('.cf-field select').length,
    cards:[...m.querySelectorAll('.cf-card b')].map(x=>x.textContent),
    hint:m.querySelector('.cf-hint')?.textContent?.trim(),
    ask:!!m.querySelector('input[type=checkbox]')&&m.textContent.includes('不保存密码，每次连接时输入'),
    buttons:[...m.querySelectorAll('button')].map(b=>b.textContent.trim()).filter(Boolean)}`);
  console.log('DLG', JSON.stringify(d));
  ok('title 新建连接', d && /新建连接/.test(d.title || ''), d && d.title);
  ok('design fields: 类型 环境 名称 主机 端口 用户名 跳板机', d && ['类型', '项目', '环境', '名称 *', '主机 *', '端口', '用户名', '跳板机'].every((l) => d.labels.includes(l)), d && d.labels);
  ok('two safety cards 只读 / 危险命令要确认', d && d.cards.join('|') === '只读|危险命令要确认', d && d.cards);
  ok('vault note', d && /加密保存在本机保险库/.test(d.hint || ''), d && d.hint);
  ok('不保存密码 option kept', d && d.ask, '');
  ok('buttons 取消 · 测试连接 · 保存并打开', d && JSON.stringify(d.buttons.filter((b) => b !== '×' && b !== '✕')).includes('"取消","测试连接","保存并打开"'), d && d.buttons);
  await shot('new-ssh');
  // Fill and tick 不保存密码: the password box is replaced and the note changes.
  await js(`const m=document.querySelector('.mask');const set=(ph,v)=>{const i=[...m.querySelectorAll('input')].find(x=>x.placeholder.startsWith(ph));i.value=v;i.dispatchEvent(new Event('input'));};
    set('如 172','web-01');set('IP 或域名','127.0.0.1');
    const cb=[...m.querySelectorAll('label')].find(l=>l.textContent.includes('不保存密码'))?.querySelector('input');cb.click();await s(300);`);
  const d2 = await js(`const m=document.querySelector('.mask');return {pw:!!m.querySelector('input[type=password]'), hint:m.querySelector('.cf-hint')?.textContent?.trim(), name:[...m.querySelectorAll('input')].find(x=>x.placeholder.startsWith('如 172'))?.value}`);
  ok('不保存密码 ticked: password box gone, note says not stored; typed values kept', d2 && !d2.pw && /不保存密码/.test(d2.hint || '') && d2.name === 'web-01', d2);
  await shot('new-ssh-ask');
  // Switch type: Redis has no username column; port follows.
  await js(`const m=document.querySelector('.mask');const sel=m.querySelector('.cf-field select');sel.value='redis';sel.dispatchEvent(new Event('change'));await s(300);`);
  const d3 = await js(`const m=document.querySelector('.mask');return {labels:[...m.querySelectorAll('.cf-fl')].map(x=>x.textContent.trim()), port:[...m.querySelectorAll('input[type=number]')][0]?.value}`);
  ok('type Redis: port 6379, ACL user shown', d3 && d3.port === '6379' && d3.labels.includes('ACL 用户'), d3);
  await shot('new-redis');
  // Back to SSH and save: the connection is created with askPassword and opens.
  await js(`const m=document.querySelector('.mask');const sel=m.querySelector('.cf-field select');sel.value='ssh';sel.dispatchEvent(new Event('change'));await s(300);
    [...m.querySelectorAll('button')].find(b=>b.textContent.trim()==='保存并打开').click();await s(1200);`);
  const saved = s.data.connections.find((c) => c.name === 'web-01');
  ok('saved with askPassword, nothing stored', saved && saved.askPassword === true && !a.hasPassword(saved.id), saved);
  const prompt = await js(`return document.querySelector('.mask')?.textContent||''`);
  ok('保存并打开 opens it: asks for the password', /每次连接时输入密码/.test(prompt), prompt.slice(0, 80));
  await js(`[...document.querySelectorAll('.mask button')].find(b=>b.textContent.trim()==='取消')?.click();await s(400);`);
  // Edit dialog: title 编辑连接, button 保存, environment locked (move by dragging).
  // The new tab is open; go back to the project page and edit the card.
  await js(`[...document.querySelectorAll('.tabs .tab')].find(t=>t.textContent.includes('项目'))?.click();await s(600);
    let c2;for(let i=0;i<20&&!c2;i++){c2=[...document.querySelectorAll('.pp-card')].find(x=>x.offsetParent&&x.textContent.includes('web-01'));if(!c2)await s(150);}
    c2.querySelector('[title=编辑]').click();await s(800);`);
  const e = await js(`const m=document.querySelector('.mask');if(!m)return null;return {title:m.querySelector('.dlg-head, h3, .t')?.textContent?.trim(), envDisabled:m.querySelectorAll('.cf-env').length===3&&!!m.querySelector('.cf-proj'), buttons:[...m.querySelectorAll('button')].map(b=>b.textContent.trim()), askChecked:[...m.querySelectorAll('label')].find(l=>l.textContent.includes('不保存密码'))?.querySelector('input')?.checked}`);
  ok('edit: 编辑连接, 保存, env fixed, 不保存密码 stays ticked', e && /编辑连接/.test(e.title) && e.envDisabled && e.buttons.includes('保存') && e.askChecked, e);
  await shot('edit-ssh');
  console.log(`DONE ${checks.filter(Boolean).length}/${checks.length}`);
  app.exit(0);
});
