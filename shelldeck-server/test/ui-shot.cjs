// UI test of the admin pages in a real browser engine (Electron), against a local server on PGlite.
// Seeds releases/devices through the public API, then drives login, overview, releases (drawer,
// rollout, forced-update confirm, withdraw confirm), new draft + drag-free upload, tokens, users, audit.
// Usage: npm run build && electron test/ui-shot.cjs   (writes test/ui-shots/*.png)
const { app, BrowserWindow } = require('electron');
const path = require('path'), fs = require('fs'), os = require('os'), crypto = require('crypto');
app.disableHardwareAcceleration();
const OUT = path.join(__dirname, 'ui-shots'); fs.mkdirSync(OUT, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
app.whenReady().then(async () => {
  // Server runs in plain Node (Electron's bundled Node is older than the server's deps support).
  const { spawn } = require('child_process');
  const child = spawn('node', [path.join(__dirname, 'ui-server.mjs')], { cwd: path.join(__dirname, '..') });
  const base = await new Promise((resolve, reject) => {
    let buf = '';
    child.stdout.on('data', (d) => { buf += d; const m = /READY (\S+)/.exec(buf); if (m) resolve(m[1]); });
    child.stderr.on('data', (d) => process.stderr.write(d));
    child.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
  const call = async (m, p, body, t) => {
    const r = await fetch(base + p, { method: m, headers: { ...(t ? { authorization: `Bearer ${t}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return r.json();
  };
  // Wide window so the screenshots show the desktop layout (two columns), as on a normal monitor.
  const win = new BrowserWindow({ width: 1680, height: 960, show: true });

  const errors = [];
  win.webContents.on('console-message', (_e, level, msg) => { if (level >= 2) errors.push(msg); });
  const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&(!t||x.textContent.includes(t)));const setv=(el,v)=>{el.value=v;el.dispatchEvent(new Event('input',{bubbles:true}))};${code}})()`).catch((e) => { errors.push(`JSERR ${e}`); return 'ERR'; });
  const shot = async (name) => { await wait(350); fs.writeFileSync(path.join(OUT, `${name}.png`), (await win.webContents.capturePage()).toPNG()); };
  const res = {};
  await win.loadURL(`${base}/`); await wait(800);
  // Show the desktop layout (~1600 CSS px wide) even on a scaled display.
  win.webContents.setZoomFactor(Math.min(1, (await win.webContents.executeJavaScript('innerWidth')) / 1600));
  await wait(300);
  res.loginShown = await js(`return !!document.querySelector('.lbox')`);
  // Wrong password.
  await js(`const i=document.querySelectorAll('.lbox input');setv(i[0],'admin');setv(i[1],'nope');q('.lbox .btn').click();await s(1200);`);
  res.wrongPw = await js(`return document.querySelector('.lbox .err').textContent`);
  await shot('01-login-error');
  await js(`const i=document.querySelectorAll('.lbox input');setv(i[1],'Admin-pass-123');q('.lbox .btn').click();await s(1500);`);
  res.tokenInSession = await js(`return /^sds_/.test(sessionStorage.getItem('sd.admin.token')||'') && !localStorage.length && !document.cookie`);
  res.overviewKpis = await js(`return [...document.querySelectorAll('.kpi')].map(k=>k.innerText.replace(/\\n/g,' '))`);
  res.chartRows = await js(`return [...document.querySelectorAll('.vb .r')].map(r=>r.innerText.replace(/\\n/g,' '))`);
  // Hover the 0.21.0 bar.
  await js(`const r=[...document.querySelectorAll('.vb .r')].find(x=>x.textContent.startsWith('0.21.0'));const b=r.getBoundingClientRect();r.dispatchEvent(new MouseEvent('mousemove',{bubbles:true,clientX:b.left+260,clientY:b.top+10}));`);
  res.tooltip = await js(`return document.querySelector('.tip')?.innerText.replace(/\\n/g,' | ')`);
  await shot('02-overview');
  // Releases page + drawer.
  await js(`location.hash='#/releases';await s(900);`);
  res.relRows = await js(`return [...document.querySelectorAll('.tr.rel:not(.th)')].map(r=>r.innerText.replace(/\\n/g,' '))`);
  await js(`[...document.querySelectorAll('.tr.rel:not(.th)')].find(r=>r.textContent.startsWith('0.21.0')).click();await s(1200);`);
  res.drawer = await js(`return document.querySelector('.dr h3')?.innerText.replace(/\\n/g,' ')`);
  res.reach = await js(`return [...document.querySelectorAll('.dr .sec')].find(x=>x.textContent.startsWith('灰度'))?.textContent`);
  res.files = await js(`return [...document.querySelectorAll('.dr .files .f')].map(f=>f.innerText.replace(/\\n/g,' '))`);
  await shot('03-releases-drawer');
  // Rollout to 50% via chip and save.
  await js(`q('.dr .chips button','50%').click();await s(200);q('.dr .btn.pri','保存修改').click();await s(1000);`);
  res.rolloutSaved = (await call('GET', '/api/v1/admin/releases', null, (await call('POST', '/api/v1/auth/login', { username: 'admin', password: 'Admin-pass-123' })).token)).find((r) => r.version === '0.21.0').rollout;
  // Forced update: confirm dialog with device count; wrong version text blocks it.
  await js(`[...document.querySelectorAll('.tr.rel:not(.th)')].find(r=>r.textContent.startsWith('0.21.0')).click();await s(900);const ck=document.querySelector('.dr input[type=checkbox]');ck.click();await s(100);setv(document.querySelector('.dr .row input.inp'),'0.21.0');q('.dr .btn.pri','保存修改').click();await s(900);`);
  res.forceDlg = await js(`return document.querySelector('.dlg')?.innerText.replace(/\\n/g,' | ')`);
  await js(`setv(document.querySelector('.dlg input'),'0.2');q('.dlg .btn','确认开启').click();await s(300);`);
  res.forceWrongBlocked = await js(`return document.querySelector('.dlg .err-line')?.textContent`);
  await shot('04-force-confirm');
  await js(`q('.dlg .btn','取消').click();await s(300);`);
  // Withdraw 0.20.0 confirm (cancel).
  await js(`[...document.querySelectorAll('.tr.rel:not(.th)')].find(r=>r.textContent.startsWith('0.20.0')).click();await s(900);q('.dr .btn.dan','撤回').click();await s(400);`);
  res.withdrawDlg = await js(`return document.querySelector('.dlg')?.innerText.replace(/\\n/g,' | ')`);
  await shot('05-withdraw-confirm');
  await js(`q('.dlg .btn','取消').click();await s(300);`);
  // New draft, upload through the file input path, then publish at 10%.
  await js(`q('.btn.pri','新建版本').click();await s(300);setv(document.querySelector('.dlg input'),'0.21.1');setv(document.querySelector('.dlg textarea'),'修复：升级后托盘图标丢失');q('.dlg .btn','创建草稿').click();await s(1200);`);
  res.draftDrawer = await js(`return document.querySelector('.dr h3')?.innerText.replace(/\\n/g,' ')`);
  res.publishDisabled = await js(`return q('.dr .btn.pri','发布')?.disabled`);
  // Simulate a drop with real File objects.
  await js(`const dt=new DataTransfer();dt.items.add(new File([new Uint8Array(200000)],'ShellDeck Setup 0.21.1.exe'));dt.items.add(new File([new Uint8Array(500)],'ShellDeck Setup 0.21.1.exe.blockmap'));
    const z=document.querySelector('.drop');z.dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer:dt}));await s(2500);`);
  res.afterUpload = await js(`return [...document.querySelectorAll('.dr .files .f')].slice(0,3).map(f=>f.innerText.replace(/\\n/g,' '))`);
  await shot('06-draft-uploaded');
  await js(`q('.dr .chips button','10%').click();await s(100);q('.dr .btn.pri','发布').click();await s(400);q('.dlg .btn.pri','发布').click();await s(1200);`);
  res.published = await js(`return [...document.querySelectorAll('.tr.rel:not(.th)')].find(r=>r.textContent.startsWith('0.21.1'))?.innerText.replace(/\\n/g,' ')`);
  // Tokens: create, shown once.
  await js(`location.hash='#/tokens';await s(800);q('.btn.pri','新建令牌').click();await s(300);setv(document.querySelector('.dlg input'),'打包机');q('.dlg .btn','创建').click();await s(900);`);
  res.tokenOnce = await js(`return /^sdt_/.test(document.querySelector('.dlg .secret')?.textContent||'')`);
  await shot('07-token-created');
  await js(`q('.dlg .btn','我已保存').click();await s(800);`);
  res.tokenList = await js(`return [...document.querySelectorAll('.tr.tok:not(.th)')].map(r=>r.innerText.replace(/\\n/g,' '))`);
  res.tokenNotInList = await js(`return !document.body.innerText.includes('sdt_')`);
  // Users + audit.
  await js(`location.hash='#/users';await s(800);`);
  res.users = await js(`return [...document.querySelectorAll('.tr.usr:not(.th)')].map(r=>r.innerText.replace(/\\n/g,' '))`);
  await shot('08-users');
  await js(`location.hash='#/audit';await s(800);`);
  res.audit = await js(`return [...document.querySelectorAll('.tr.aud:not(.th)')].slice(0,6).map(r=>r.innerText.replace(/\\n/g,' '))`);
  await shot('09-audit');
  await js(`location.hash='#/devices';await s(800);`);
  res.devices = await js(`return document.querySelectorAll('.tr.dev:not(.th)').length`);
  await shot('10-devices');
  // XSS check: a release note with markup renders as text.
  const T2 = (await call('POST', '/api/v1/auth/login', { username: 'admin', password: 'Admin-pass-123' })).token;
  const x = await call('POST', '/api/v1/admin/releases', { version: '0.30.0', notes: '<img src=x onerror="window.__pwned=1">' }, T2);
  await js(`location.hash='#/releases';await s(700);[...document.querySelectorAll('.tr.rel:not(.th)')].find(r=>r.textContent.startsWith('0.30.0')).click();await s(900);`);
  res.xssInert = await js(`return !window.__pwned && document.querySelector('.dr textarea').value.startsWith('<img')`);
  await call('DELETE', `/api/v1/admin/releases/${x.id}`, null, T2);
  // Logout clears the session.
  await js(`q('.me>button').click();await s(200);q('.menu div','退出登录').click();await s(900);`);
  res.loggedOut = await js(`return !!document.querySelector('.lbox') && !sessionStorage.getItem('sd.admin.token')`);
  res.consoleErrors = errors;
  console.log('RES ' + JSON.stringify(res, null, 1));
  child.kill();
  app.quit();
});
