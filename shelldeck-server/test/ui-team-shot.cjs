// UI test of the admin 团队 pages in a real browser engine against ui-team-server.mjs.
// Drives: system admin -> team list, members (change role / flags / add member / remove),
// projects (archive), log; then a team admin (zhangwei) sees only his team; an editor is refused.
// Usage: npm run build && electron test/ui-team-shot.cjs   (writes test/ui-shots/team-*.png)
const { app, BrowserWindow } = require('electron');
const path = require('path'), fs = require('fs');
app.disableHardwareAcceleration();
const OUT = path.join(__dirname, 'ui-shots'); fs.mkdirSync(OUT, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  const { spawn } = require('child_process');
  const child = spawn('node', [path.join(__dirname, 'ui-team-server.mjs')], { cwd: path.join(__dirname, '..') });
  const [base, teamId] = await new Promise((resolve, reject) => {
    let buf = '';
    child.stdout.on('data', (d) => { buf += d; const m = /READY (\S+) (\S+) (\S+)/.exec(buf); if (m) resolve([m[1], m[2], m[3]]); });
    child.stderr.on('data', (d) => process.stderr.write(d));
    child.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
  const win = new BrowserWindow({ width: 1600, height: 900, show: true });
  const errors = [];
  win.webContents.on('console-message', (_e, level, msg) => { if (level >= 2) errors.push(msg); });
  const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&(!t||x.textContent.includes(t)));const setv=(el,v)=>{el.value=v;el.dispatchEvent(new Event('input',{bubbles:true}))};${code}})()`).catch((e) => { errors.push(`JSERR ${e}`); return 'ERR'; });
  const shot = async (name) => { await wait(400); fs.writeFileSync(path.join(OUT, `team-${name}.png`), (await win.webContents.capturePage()).toPNG()); };
  const login = async (u, p) => {
    await win.loadURL(`${base}/admin/`); await wait(500);
    await js(`sessionStorage.clear();location.hash='';`);
    await win.loadURL(`${base}/admin/`); await wait(600);
    await js(`const i=document.querySelectorAll('.login input');setv(i[0],'${u}');setv(i[1],'${p}');q('.login .btn').click();await s(1200);`);
  };
  const res = {};

  // ---- system admin
  await login('admin', 'Admin-pass-123');
  res.nav = await js(`return [...document.querySelectorAll('.nav a')].map(a=>a.textContent)`);
  await js(`location.hash='#/teams';await s(900);`);
  res.list = await js(`return [...document.querySelectorAll('.tr.tm-list:not(.th)')].map(r=>r.innerText.replace(/\\n/g,' | '))`);
  await shot('01-list');

  await js(`location.hash='#/teams/${teamId}';await s(1000);`);
  res.members = await js(`return [...document.querySelectorAll('.tr.tm-mem:not(.th)')].map(r=>{const c=r.querySelectorAll('input[type=checkbox]');return [r.querySelector('.tm-who b').textContent, r.querySelector('select').value, c[0].checked+(c[0].disabled?'(锁)':''), c[1].checked+(c[1].disabled?'(锁)':'')].join(' ')})`);
  await shot('02-members');

  // change wangqiang editor -> viewer: upload box must lock to unchecked
  await js(`const row=[...document.querySelectorAll('.tr.tm-mem')].find(r=>r.textContent.includes('王强'));const sel=row.querySelector('select');sel.value='viewer';sel.dispatchEvent(new Event('change',{bubbles:true}));await s(1200);`);
  res.afterViewer = await js(`const row=[...document.querySelectorAll('.tr.tm-mem')].find(r=>r.textContent.includes('王强'));const c=row.querySelectorAll('input[type=checkbox]');return [row.querySelector('select').value, c[0].disabled, c[0].checked, c[1].checked]`);
  // tick 上传 for zhaomin? she's a viewer -> locked. Tick export for zhaomin instead.
  await js(`const row=[...document.querySelectorAll('.tr.tm-mem')].find(r=>r.textContent.includes('赵敏'));const c=row.querySelectorAll('input[type=checkbox]')[1];c.click();await s(1200);`);
  res.zhaominExport = await js(`const row=[...document.querySelectorAll('.tr.tm-mem')].find(r=>r.textContent.includes('赵敏'));return row.querySelectorAll('input[type=checkbox]')[1].checked`);

  // add member dialog
  await js(`q('.btn.pri','添加成员').click();await s(800);`);
  res.pickable = await js(`return [...document.querySelectorAll('.tm-pick>div')].map(d=>d.innerText.replace(/\\s+/g,' '))`);
  await js(`q('.tm-pick>div','周杰').click();await s(200);q('.dlg .seg button','可编辑').click();await s(200);`);
  res.flagsEditor = await js(`return [...document.querySelectorAll('.dlg .tm-flag input')].map(i=>i.disabled)`);
  await js(`q('.dlg .seg button','只读').click();await s(200);`);
  res.flagsViewer = await js(`return [...document.querySelectorAll('.dlg .tm-flag')].map(f=>f.innerText.replace(/\\s+/g,' '))`);
  await js(`document.querySelectorAll('.dlg .tm-flag input')[1].click();await s(150);`);
  await shot('03-add-member');
  await js(`q('.dlg .btn.pri','添加').click();await s(1200);`);
  res.added = await js(`return !![...document.querySelectorAll('.tr.tm-mem')].find(r=>r.textContent.includes('周杰'))`);

  // remove chenchen: she downloaded secrets earlier, so the toast warns
  await js(`const row=[...document.querySelectorAll('.tr.tm-mem')].find(r=>r.textContent.includes('陈晨'));row.querySelector('.btn.dan').click();await s(500);`);
  res.removeDialog = await js(`return document.querySelector('.dlg .b').innerText.replace(/\\n/g,' ')`);
  await js(`q('.dlg .btn.dan','移出').click();await s(1200);`);
  res.removeToast = await js(`return [...document.querySelectorAll('.toast')].map(t=>t.textContent).pop()`);
  await shot('04-after-edits');

  // projects tab
  await js(`q('.tm-tabs span','团队项目').click();await s(900);`);
  res.projects = await js(`return [...document.querySelectorAll('.tr.tm-prj:not(.th)')].map(r=>r.innerText.replace(/\\n/g,' | '))`);
  await shot('05-projects');
  // archive liteaiss
  await js(`const row=[...document.querySelectorAll('.tr.tm-prj')].find(r=>r.textContent.includes('liteaiss'));q.call(null);[...row.querySelectorAll('.btn')].find(b=>b.textContent==='下架').click();await s(1200);`);
  res.archived = await js(`const row=[...document.querySelectorAll('.tr.tm-prj')].find(r=>r.textContent.includes('liteaiss'));return row.classList.contains('tm-arch')`);
  // delete with wrong code is refused
  await js(`const row=[...document.querySelectorAll('.tr.tm-prj')].find(r=>r.textContent.includes('老项目'));[...row.querySelectorAll('.btn')].find(b=>b.textContent==='删除').click();await s(500);setv(document.querySelector('.dlg input'),'WRONG');q('.dlg .btn.dan','回收站').click();await s(700);`);
  res.deleteWrong = await js(`return document.querySelector('.dlg .err-line').textContent`);
  await shot('06-delete-confirm');
  // right code: goes to the 回收站 (real browser fetch, so this also checks the DELETE body arrives)
  await js(`setv(document.querySelector('.dlg input'),'OLD-2025');q('.dlg .btn.dan','回收站').click();await s(1200);`);
  res.binSection = await js(`return [document.querySelector('.tm-binh')?.innerText.replace(/\\n/g,' '), ...[...document.querySelectorAll('.tm-bin .tr.tm-prj:not(.th)')].map(r=>r.innerText.replace(/\\n/g,' | '))]`);
  await shot('06b-bin');
  await js(`const row=[...document.querySelectorAll('.tm-bin .tr.tm-prj')].find(r=>r.textContent.includes('老项目'));[...row.querySelectorAll('.btn')].find(b=>b.textContent==='恢复').click();await s(1200);`);
  res.afterRestore = await js(`return [!!document.querySelector('.tm-bin'), [...document.querySelectorAll('.tr.tm-prj:not(.th)')].some(r=>r.textContent.includes('老项目'))]`);

  // log tab
  await js(`q('.tm-tabs span','团队日志').click();await s(1000);`);
  res.log = await js(`return [...document.querySelectorAll('.tr.tm-log:not(.th)')].slice(0,8).map(r=>r.innerText.replace(/\\n/g,' | '))`);
  res.access = await js(`return [...document.querySelectorAll('.tr.tm-acc:not(.th)')].map(r=>r.innerText.replace(/\\n/g,' | '))`);
  await shot('07-log');

  // ---- team admin: only his team, only the 团队 page
  await login('zhangwei', 'zhangwei-Pass-123');
  res.taNav = await js(`return [...document.querySelectorAll('.nav a')].map(a=>a.textContent)`);
  res.taList = await js(`return [...document.querySelectorAll('.tr.tm-list:not(.th)')].map(r=>r.querySelector('b').textContent)`);
  res.taCreate = await js(`return !!q('.btn.pri','新建团队')`);
  await js(`location.hash='#/users';await s(800);`);
  res.taUsersRedirect = await js(`return document.querySelector('.nav a.on')?.textContent`);
  await js(`location.hash='#/teams/${teamId}';await s(900);`);
  res.taButtons = await js(`return [...document.querySelectorAll('.bar .btn')].map(b=>b.textContent)`);
  await shot('08-team-admin');

  // ---- editor (lina): refused
  await login('lina', 'lina-Pass-123');
  res.editor = await js(`return (document.querySelector('.login .err')||document.querySelector('.login'))?.innerText.slice(0,80)`);
  await shot('09-editor-refused');

  console.log(JSON.stringify({ ...res, errors }, null, 1));
  child.kill();
  app.quit();
});
