// v0.26 PC team page (design/v28-team3.html 图 4 / 图 5) in the real renderer against the real
// main-process TeamClient + a local HTTPS server with a real master key. The admin sets up the
// team over the API (as the web UI does). Drives a viewer (zhaomin) and an uploader (lina):
//   offline login page -> sign in -> permissions + project list -> download -> tree ⚑ badge ->
//   right-click shows greyed items with reasons -> edit refused -> removed by admin -> refresh locks
//   -> remove from this machine. Then lina uploads her personal project via right-click.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const { spawn } = require('child_process');
app.disableHardwareAcceleration();
const ROOT = path.join(__dirname, '..');
const D = path.join(ROOT, 'shelldeck', 'dist', 'main');
const APP = path.join(ROOT, 'shelldeck', 'dist');
const E2E = path.join(os.tmpdir(), 'sd-e2e');
const PORT = 18953;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  const srv = spawn('node', [path.join(__dirname, 'team-server.mjs'), String(PORT), path.join(E2E, 'cert.pem'), path.join(E2E, 'key.pem')], { cwd: __dirname });
  await new Promise((r, j) => { let b = ''; srv.stdout.on('data', (d) => { b += d; if (/READY/.test(b)) r(); }); srv.stderr.on('data', (d) => process.stderr.write(d)); srv.on('exit', (c) => j(new Error('exit ' + c))); });
  const https = require('https');
  const agent = new https.Agent({ ca: fs.readFileSync(path.join(E2E, 'cert.pem')) });
  const api = (method, p, body, token) => new Promise((resolve, reject) => {
    const payload = body ? Buffer.from(JSON.stringify(body)) : null;
    const r = https.request({ host: '127.0.0.1', port: PORT, path: p, method, agent, headers: { ...(payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) } }, (s) => { let b = ''; s.on('data', (d) => (b += d)); s.on('end', () => { try { resolve(b ? JSON.parse(b) : null); } catch { resolve({ raw: b }); } }); });
    r.on('error', reject); r.end(payload ?? undefined);
  });
  const admin = (await api('POST', '/api/v1/auth/login', { username: 'admin', password: 'Admin-pass-123' })).token;
  const ids = {};
  for (const [u, n] of [['zhangwei', '张伟'], ['zhaomin', '赵敏'], ['lina', '李娜']]) ids[u] = (await api('POST', '/api/v1/admin/users', { username: u, password: `${u}-Pass-1234`, displayName: n }, admin)).id;
  const T = (await api('POST', '/api/v1/admin/teams', { name: '交付一部' }, admin)).id;
  await api('POST', `/api/v1/admin/teams/${T}/members`, { userId: ids.zhangwei, role: 'admin' }, admin);
  await api('POST', `/api/v1/admin/teams/${T}/members`, { userId: ids.zhaomin, role: 'viewer' }, admin);
  await api('POST', `/api/v1/admin/teams/${T}/members`, { userId: ids.lina, role: 'editor', canUpload: true, canExport: true }, admin);
  // zhangwei uploads three projects straight through the API (plaintext secrets; the server encrypts).
  const zw = (await api('POST', '/api/v1/auth/login', { username: 'zhangwei', password: 'zhangwei-Pass-1234' })).token;
  const proj = (name, n) => {
    const items = [{ kind: 'meta', key: 'project', data: { name } }, { kind: 'env', key: 'e-prod', data: { name: '生产', kind: 'prod' } }, { kind: 'env', key: 'e-test', data: { name: '测试', kind: 'test' } }];
    for (let i = 0; i < n; i++) {
      items.push({ kind: 'conn', key: `c${i}`, data: { name: `app-${String(i + 1).padStart(2, '0')}`, type: 'ssh', host: `10.8.1.${20 + i}`, port: 22, username: 'root', envKey: i % 3 ? 'e-test' : 'e-prod', envKind: i % 3 ? 'test' : 'prod' } });
      items.push({ kind: 'secret', key: `conn:c${i}:password`, data: `Pw-${i}-x` });
    }
    return items;
  };
  await api('POST', `/api/v1/teams/${T}/projects`, { code: 'YF-ZHYQ-2026-018', name: '某市智慧园区', items: proj('某市智慧园区', 14) }, zw);
  const p2 = (await api('POST', `/api/v1/teams/${T}/projects`, { code: 'XLGC-2026', name: '某区雪亮工程运维', items: proj('某区雪亮工程运维', 31) }, zw)).id;
  await api('POST', `/api/v1/teams/${T}/projects`, { code: 'LITEAISS', name: 'liteaiss', items: proj('liteaiss', 6) }, zw);

  const { Store } = require(path.join(D, 'store'));
  const { Api } = require(path.join(D, 'api'));
  const { TeamClient } = require(path.join(D, 'team'));
  const { Updater } = require(path.join(D, 'updater'));
  const resDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-s44-res-'));
  fs.mkdirSync(path.join(resDir, 'update'));
  fs.copyFileSync(path.join(E2E, 'cert.pem'), path.join(resDir, 'update', 'server.pem'));
  fs.writeFileSync(path.join(resDir, 'update', 'update.json'), JSON.stringify({ server: `https://127.0.0.1:${PORT}`, certFile: 'server.pem' }));
  Object.defineProperty(process, 'resourcesPath', { value: resDir });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-s44-'));
  const s = new Store(dir); s.unlock('demo-master');
  let win;
  const a = new Api(s, (ch, ...x) => win && !win.isDestroyed() && win.webContents.send(ch, ...x));
  a.saveProject({ name: '我的测试环境', code: 'MY-TEST' });
  const mine = s.data.projects[0];
  a.saveConnection({ id: '', envId: s.data.envs.find((e) => e.projectId === mine.id && e.kind === 'test').id, name: 'local-vm', type: 'ssh', host: '192.168.1.10', port: 22, username: 'root', jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0 }, 'vm-pw');
  s.save(); s.lock();
  const team = new TeamClient(s, new Updater(dir, () => {}, false));
  a.exportCheck = (tid, tpid, n) => team.exportCheck(tid, tpid, n);
  for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) ipcMain.handle('api:' + m, async (_e, ...x) => { try { return { ok: true, value: await a[m](...x) }; } catch (e) { return { ok: false, error: e.message }; } });
  for (const ch of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem', 'bg:read', 'bg:pick', 'bg:clear', 'update:info']) ipcMain.handle(ch, () => null);
  const TT = (f) => async (_e, ...x) => { try { return { ok: true, value: await f(...x) }; } catch (e) { return { ok: false, error: e.message, code: e.code }; } };
  const M = ['status', 'login', 'logout', 'overview', 'localState', 'share', 'download', 'preview', 'sync', 'detach'];
  for (const m of M) ipcMain.handle('team:' + m, TT((...x) => team[m](...x)));
  const pre = path.join(__dirname, 'shot-preload-team.js');
  fs.writeFileSync(pre, fs.readFileSync(path.join(__dirname, 'shot-preload.js'), 'utf8').replace('  update: {', `  team: Object.fromEntries(${JSON.stringify(M)}.map((m) => [m, (...a) => ipcRenderer.invoke('team:' + m, ...a)])),\n  update: {`));

  const out = path.join(__dirname, 'shots44'); fs.mkdirSync(out, { recursive: true });
  const shot = async (n) => { await wait(450); fs.writeFileSync(path.join(out, n + '.png'), (await win.webContents.capturePage()).toPNG()); };
  const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&(!t||x.textContent.includes(t)));const setv=(el,v)=>{el.value=v;el.dispatchEvent(new Event('input',{bubbles:true}))};${code}})()`).catch((e) => { console.log('JSERR ' + String(e).slice(0, 300)); return 'ERR'; });
  // The 项目 button's title carries its shortcut (项目（Ctrl+B）), so match by prefix too.
  const rail = (title) => js(`[...document.querySelectorAll('.rail>.rb')].find(x=>x.title===${JSON.stringify(title)}||x.title.startsWith(${JSON.stringify(title + '（')})).click();await s(900);`);
  const menuOf = async (projName) => {
    await js(`const g=[...document.querySelectorAll('.side .grp')].find(x=>x.textContent.includes(${JSON.stringify(projName)}));g.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:240,clientY:g.getBoundingClientRect().top+10}));await s(700);`);
    return js(`return [...document.querySelectorAll('.ctxmenu .mi')].map(x=>x.innerText.replace(/\\n/g,' ')+(x.classList.contains('dis')?' [灰]':''))`);
  };
  const res = {};

  win = new BrowserWindow({ width: 1400, height: 860, show: true, webPreferences: { preload: pre, contextIsolation: true } });
  win.webContents.on('console-message', (_e, l, m) => { if (l >= 2) console.log('CONSOLE ' + m.slice(0, 250)); });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(800);
  await js(`localStorage.clear();const pw=document.querySelector('.lock input');if(pw){pw.value='demo-master';document.querySelector('.lock .btn.pri').click();}await s(2200);`);

  // ---- not signed in
  await rail('团队');
  res.offlinePage = await js(`return document.querySelector('.tm-wrap')?.innerText.replace(/\\n+/g,' | ').slice(0,260)`);
  res.personalMenuOffline = await menuOf('我的测试环境');
  await js(`document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));await s(200);`);
  await shot('01-offline-login');

  // ---- sign in as zhaomin (viewer)
  await js(`const i=document.querySelectorAll('.tm-login input');setv(i[0],'zhaomin');setv(i[1],'zhaomin-Pass-1234');q('.tm-login .btn.pri').click();await s(2500);`);
  res.perms = await js(`return document.querySelector('.tm-perms')?.innerText.replace(/\\n/g,' ')`);
  res.projects = await js(`return [...document.querySelectorAll('.tm-pr')].map(r=>r.innerText.replace(/\\n/g,' | '))`);
  await js(`const r=[...document.querySelectorAll('.tm-pr')].find(x=>x.textContent.includes('某区雪亮'));r.querySelector('.btn').click();await s(2500);`);
  await js(`for(let i=0;i<30&&document.querySelectorAll('.tm-pr').length<3;i++)await s(200);const r=[...document.querySelectorAll('.tm-pr')].find(x=>x.textContent.includes('某市智慧园区'));r.querySelector('.btn').click();await s(2500);`);
  // The page repaints after each download; wait for the rows to be back.
  await js(`for(let i=0;i<30&&document.querySelectorAll('.tm-pr').length<3;i++)await s(200);`);
  res.afterDownload = await js(`return [...document.querySelectorAll('.tm-pr')].map(r=>r.innerText.replace(/\\n/g,' | '))`);
  res.hint = await js(`return document.querySelector('.tm-hint')?.innerText`);
  await shot('02-signed-in-viewer');

  // ---- project tree: ⚑ badge + greyed menu
  await rail('项目');
  res.badge = await js(`const g=[...document.querySelectorAll('.side .grp')].find(x=>x.textContent.includes('某区雪亮'));return g?.querySelector('.pj-team')?.title`);
  res.viewerMenu = await menuOf('某区雪亮工程运维');
  await shot('03-viewer-menu');
  await js(`document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));await s(200);`);
  // editing is refused by the main process, not only hidden in the UI
  const tc = s.data.connections.find((c) => c.name === 'app-01' && s.data.envs.find((e) => e.id === c.envId)?.projectId === s.data.projects.find((p) => p.code === 'XLGC-2026').id);
  res.editRefused = await js(`const r=await window.sd.call('saveConnection',${JSON.stringify({ ...tc, port: 2222 })});return r.ok?'saved?!':r.error`);
  res.exportRefused = await js(`const p=(await window.sd.call('data')).value.projects.find(x=>x.code==='XLGC-2026');const d=(await window.sd.call('data')).value;const r=await window.sd.call('exportProject',{projectId:p.id,envIds:d.envs.filter(e=>e.projectId===p.id).map(e=>e.id),certs:false,secrets:true,commands:false,passphrase:'Pack-pass-123',dir:${JSON.stringify(os.tmpdir())}});return r.ok?'exported?!':r.error`);

  // ---- admin takes the project down: refresh locks it
  await api('PATCH', `/api/v1/admin/teams/${T}/projects/${p2}`, { archived: true }, admin);
  await rail('团队');
  await wait(1500);
  res.lockedSection = await js(`return [...document.querySelectorAll('.tm-th2')].map(x=>x.innerText.replace(/\\n/g,' '))`);
  res.toastAfterRefresh = await js(`return [...document.querySelectorAll('.toast')].map(t=>t.textContent).join(' / ')`);
  await shot('04-revoked');
  await rail('项目');
  res.lockedBadge = await js(`const g=[...document.querySelectorAll('.side .grp')].find(x=>x.textContent.includes('某区雪亮'));return g?.querySelector('.pj-team')?.textContent+' '+g?.querySelector('.pj-team')?.title`);
  res.lockedMenu = await menuOf('某区雪亮工程运维');
  await shot('05-locked-menu');
  await js(`document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));await s(200);`);
  // remove from this machine
  await rail('团队');
  await js(`const r=[...document.querySelectorAll('.tm-pr')].find(x=>x.textContent.includes('已锁定'));r.querySelector('.btn.dan').click();await s(600);q('.mask .btn','移除').click();await s(1500);`);
  res.removed = !s.data.projects.some((p) => p.code === 'XLGC-2026');

  // ---- sign out, sign in as lina (editor + upload) and upload my personal project
  await js(`q('.tm-acct .btn','退出登录').click();await s(500);q('.mask .btn.pri','退出登录').click();await s(1500);`);
  res.afterLogout = await js(`return !!document.querySelector('.tm-login')`);
  await js(`const i=document.querySelectorAll('.tm-login input');setv(i[0],'lina');setv(i[1],'lina-Pass-1234');q('.tm-login .btn.pri').click();await s(2500);`);
  res.linaPerms = await js(`return document.querySelector('.tm-perms')?.innerText.replace(/\\n/g,' ')`);
  await rail('项目');
  res.personalMenuOnline = await menuOf('我的测试环境');
  await js(`q('.ctxmenu .mi','上传到团队').click();await s(1500);`);
  res.uploadDialog = await js(`return document.querySelector('.mask .dlg')?.innerText.replace(/\\n+/g,' | ').slice(0,300)`);
  await shot('06-upload-dialog');
  await js(`q('.mask .btn.pri','上传').click();await s(2000);`);
  res.uploaded = !!s.data.projects.find((p) => p.code === 'MY-TEST')?.team;
  await rail('团队');
  await wait(1500);
  res.linaProjects = await js(`return [...document.querySelectorAll('.tm-pr')].map(r=>r.innerText.replace(/\\n/g,' | '))`);
  await shot('07-editor');

  // ---- 误删: the admin deletes lina's MY-TEST; her copy offers the three ways back
  const myTp = s.data.projects.find((p) => p.code === "MY-TEST").team.teamProjectId;
  await api('DELETE', `/api/v1/admin/teams/${T}/projects/${myTp}`, { confirm: 'MY-TEST' }, admin);
  await rail('项目'); await rail('团队'); await wait(1500);
  res.deletedSection = await js(`return [...document.querySelectorAll('.tm-th2')].map(x=>x.innerText.replace(/\\n/g,' ')).filter(t=>t.includes('已删除'))`);
  res.deletedRow = await js(`const sec=[...document.querySelectorAll('.tm-team')].find(x=>x.textContent.includes('团队里已删除'));return sec?[...sec.querySelectorAll('.tm-pr')].map(r=>r.innerText.replace(/\\n/g,' | ')):null`);
  await shot('08-deleted-section');
  await rail('项目');
  res.deletedBadge = await js(`const g=[...document.querySelectorAll('.side .grp')].find(x=>x.textContent.includes('我的测试环境'));return g?.querySelector('.pj-team')?.textContent+' '+(g?.querySelector('.pj-team')?.title||'').slice(0,30)`);
  res.deletedMenu = await menuOf('我的测试环境');
  await shot('09-deleted-menu');
  // re-upload from the menu
  await js(`q('.ctxmenu .mi','重新上传到团队').click();await s(1500);`);
  res.reuploadDialog = await js(`return document.querySelector('.mask .dlg')?.innerText.replace(/\\n+/g,' | ').slice(0,200)`);
  await shot('10-reupload-dialog');
  await js(`q('.mask .btn.pri','上传').click();await s(2000);`);
  const afterRe = s.data.projects.find((p) => p.code === 'MY-TEST').team;
  res.reuploaded = !!afterRe && !afterRe.revoked && afterRe.teamProjectId !== myTp;
  // delete again, then 转为我的项目 from the menu
  await api('DELETE', `/api/v1/admin/teams/${T}/projects/${afterRe.teamProjectId}`, { confirm: 'MY-TEST' }, admin);
  await rail('团队'); await wait(1500); await rail('项目');
  await menuOf('我的测试环境');
  await js(`q('.ctxmenu .mi','转为我的项目').click();await s(700);`);
  res.detachDialog = await js(`return [...document.querySelectorAll('.mask .dlg')].map(d=>d.innerText.replace(/\\n+/g,' | ').slice(0,160))`);
  await shot('11-detach-dialog');
  await js(`const b=[...document.querySelectorAll('.mask .btn')].find(x=>x.textContent.trim()==='转为我的项目');b&&b.click();await s(1500);`);
  res.detachToast = await js(`return [...document.querySelectorAll('.toast')].map(t=>t.textContent).pop()`);
  res.detached = !s.data.projects.find((p) => p.code === 'MY-TEST').team;
  res.detachedMenu = await menuOf('我的测试环境');
  await js(`document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));await s(200);`);

  console.log(JSON.stringify(res, null, 1));
  srv.kill();
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(resDir, { recursive: true, force: true });
  app.quit();
});
