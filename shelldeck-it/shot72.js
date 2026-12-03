// Project lock + 每次连接时输入密码 (2026-12-01), against the test SSH server on 2222.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api } = require(path.join(APP, 'main', 'api'));
app.disableHardwareAcceleration();
setTimeout(() => { console.log('TIMEOUT'); app.exit(1); }, 150000);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 's72-'));
const s = new Store(tmp); s.unlock('demo-master');
let win;
const a = new Api(s, (ch, ...x) => win && !win.isDestroyed() && win.webContents.send(ch, ...x));
a.saveProject({ name: 'liteaiss', code: 'LITEAISS' });
a.saveProject({ name: 'other', code: 'OTHER' });
const env = (pn, k) => s.data.envs.find((e) => e.kind === k && e.projectId === s.data.projects.find((p) => p.name === pn).id);
const base = { id: '', type: 'ssh', host: '127.0.0.1', port: 2222, username: 'test', jumpChain: [], confirmDanger: false, owner: 'personal', createdAt: 0, readOnly: false };
a.saveConnection({ ...base, envId: env('liteaiss', 'dev').id, name: 'app-01' }, 'test');
a.saveConnection({ ...base, envId: env('other', 'dev').id, name: 'ask-01', askPassword: true }, undefined);
s.save(); s.lock();
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) ipcMain.handle('api:' + m, async (_e, ...x) => {
  try { return { ok: true, value: await a[m](...x) }; } catch (e) {
    if (e.constructor.name === 'ProjectSecretLocked') return { ok: false, error: e.message, projectLocked: e.projectId };
    if (e.constructor.name === 'NeedPassword') return { ok: false, error: e.message, needPassword: true };
    return { ok: false, error: e.message };
  }
});
for (const ch of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem', 'bg:read', 'bg:pick', 'bg:clear', 'update:info', 'update:busy', 'update:check', 'sys:idle']) ipcMain.handle(ch, () => 0);
for (const m of ['status', 'login', 'logout', 'overview', 'localState', 'share', 'download', 'preview', 'sync', 'detach']) ipcMain.handle('team:' + m, () => ({ ok: true, value: { loggedIn: false } }));
const out = path.join(__dirname, 'shots72'); fs.mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = [];
const ok = (n, c, d) => { checks.push(!!c); console.log((c ? 'PASS ' : 'FAIL ') + n + (c ? '' : '  ' + JSON.stringify(d).slice(0, 400))); };
const shot = async (n) => { await wait(400); fs.writeFileSync(path.join(out, n + '.png'), (await win.webContents.capturePage()).toPNG()); };

app.whenReady().then(async () => {
  win = new BrowserWindow({ width: 1440, height: 860, show: true, webPreferences: { preload: path.join(APP, 'main', 'preload.js'), contextIsolation: true, sandbox: true } });
  win.webContents.on('console-message', (_e, l, m) => { if (l >= 2) console.log('CONSOLE ' + m.slice(0, 250)); });
  await win.webContents.session.clearStorageData({ storages: ['localstorage'] });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(800);
  const js = (c) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));${c}})()`).catch((e) => 'JSERR ' + e);
  await js(`const p=document.querySelector('#lkPw');p.value='demo-master';p.dispatchEvent(new Event('input'));document.querySelector('.lock .btn.pri').click();await s(2200);`);
  const projRow = (name) => `[...document.querySelectorAll('.side .grp')].find(g=>g.querySelector('.pj-nm')?.textContent==='${name}')`;
  const menu = (name, item) => js(`const g=${projRow(name)};g.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:200,clientY:200}));await s(500);
    const it=[...document.querySelectorAll('.ctx *, .ctxmenu *, [class*=menu] *')].find(x=>x.children.length<=2&&x.textContent.trim().startsWith('${item}'));if(!it)return 'noitem';it.click();await s(500);return 'ok'`);
  const dlgFill = (vals, btn) => js(`const ins=[...document.querySelectorAll('.mask input[type=password]')];${JSON.stringify(vals)}.forEach((v,i)=>{ins[i].value=v;ins[i].dispatchEvent(new Event('input'));});
    [...document.querySelectorAll('.mask button')].find(b=>b.textContent.trim()==='${btn}').click();await s(900);return document.querySelector('.mask .err, .mask .dlg-err')?.textContent||''`);

  // 1. Set a project lock.
  ok('menu has 设置项目锁', (await menu('liteaiss', '🔒 设置项目锁')) === 'ok', '');
  await shot('set-lock');
  await dlgFill(['pp1234', 'pp1234'], '设置');
  const st1 = await js(`return {badge:!!${projRow('liteaiss')}?.querySelector('.pj-lock'), on:!!${projRow('liteaiss')}?.querySelector('.pj-lock.on')}`);
  ok('lock badge shows, still unlocked', st1.badge && !st1.on, st1);
  // 2. Lock now: badge turns on, the project can't expand.
  await js(`document.querySelector('.mask')?.remove();`);
  ok('menu 立即锁定', (await menu('liteaiss', '🔒 立即锁定')) === 'ok', '');
  await wait(600);
  const st2 = await js(`return {on:!!${projRow('liteaiss')}?.querySelector('.pj-lock.on'), conns:[...document.querySelectorAll('.side .leaf, .side [data-conn]')].map(x=>x.textContent).join('|')}`);
  ok('locked: badge on, its connections not listed', st2.on && !/app-01/.test(st2.conns), st2);
  const pg = await js(`return document.querySelector('.pane.on')?.innerText||''`);
  ok('locked: project page hides connections', !/app-01/.test(pg) && /已锁定/.test(pg), pg.slice(0,120));
  await shot('locked-tree');
  // 3. Clicking the locked project asks for the password; wrong then right.
  await js(`${projRow('liteaiss')}.click();await s(600);`);
  ok('unlock dialog opens', await js(`return !!document.querySelector('.mask') && document.querySelector('.mask').textContent.includes('已锁定')`), '');
  await shot('unlock-dialog');
  const err = await dlgFill(['wrong'], '解锁');
  const still = await js(`return !!document.querySelector('.mask')`);
  ok('wrong project password refused, dialog stays', still, err);
  await dlgFill(['pp1234'], '解锁');
  const st3 = await js(`return {mask:!!document.querySelector('.mask'), on:!!${projRow('liteaiss')}?.querySelector('.pj-lock.on')}`);
  ok('right password unlocks', !st3.mask && !st3.on, st3);
  // 4. Ask-password connection: opening it asks, and the session connects with the typed password.
  await js(`[...document.querySelectorAll('.rail .rb')].find(b=>b.title.startsWith('项目')).click();await s(500);
    ${projRow('other')}.click();await s(800);
    let card;for(let i=0;i<20&&!card;i++){card=[...document.querySelectorAll('.pp-card')].find(x=>x.offsetParent&&x.textContent.includes('ask-01'));if(!card)await s(150);}
    card.querySelector('.pp-open').click();await s(1500);`);
  const askDlg = await js(`return document.querySelector('.mask')?.textContent||''`);
  ok('ask-password connection prompts on open', /每次连接时输入密码/.test(askDlg), askDlg.slice(0, 80));
  await shot('ask-password');
  await dlgFill(['test'], '连接');
  await wait(2500);
  const sftp = await js(`for(let i=0;i<40&&!document.querySelector(".pane.on .sftp-files .frow");i++)await s(250);return document.querySelectorAll(".pane.on .sftp-files .frow").length`);
  const dbg = await js(`return {mask:document.querySelector(".mask")?.textContent?.slice(0,120), pane:document.querySelector(".pane.on")?.className, term:document.querySelector(".pane.on .xterm-rows")?.textContent?.slice(0,200), toast:[...document.querySelectorAll(".toast")].map(t=>t.textContent).join("|")}`);
  console.log("DBG", JSON.stringify(dbg));console.log("FILES", await js(`const p=document.querySelector(".pane.on");return JSON.stringify({path:p.querySelector(".sftp-path input")?.value, list:p.querySelector(".sftp-files .list")?.innerText?.slice(0,200), side:p.className})`));
  ok("connected with the typed password (shell prompt)", /Welcome to ShellDeck test server/.test(dbg.term||""), dbg.term);
  const ask = s.data.connections.find((c) => c.name === "ask-01");
  // While the session is open the password is held in memory; the vault file on disk never has it.
  const { decrypt } = require(path.join(APP, 'main', 'crypto'));
  const disk = JSON.parse(decrypt(fs.readFileSync(path.join(tmp, 'vault.bin')), 'demo-master'));
  ok('typed password never written to the vault file', disk.passwords[ask.id] === undefined, Object.keys(disk.passwords));
  // Closing the tab forgets it: reopening asks again.
  await js(`document.querySelector('.tabs .tab.on .x, .tabs .tab.on [title*=关闭]')?.click();await s(800);`);
  ok('closing the tab forgets the password', a.hasPassword(ask.id) === false, '');
  console.log(`DONE ${checks.filter(Boolean).length}/${checks.length}`);
  app.exit(0);
});
