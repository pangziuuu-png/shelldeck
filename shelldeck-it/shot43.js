// v0.25 网络探测 in a real SSH tab: the 探测 side panel against the test SSH server
// (servers.js on 127.0.0.1:2222), probing from that server. Asserts, then screenshots.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api } = require(path.join(APP, 'main', 'api'));
app.disableHardwareAcceleration();

const PORT = Number(process.env.SSH_PORT || 2222);
const s = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 's43-')));
s.unlock('demo-master');
let win;
const api = new Api(s, (ch, ...a) => win && !win.isDestroyed() && win.webContents.send(ch, ...a));
api.saveProject({ name: '某市智慧园区', code: 'ZHYQ-2026' });
const env = s.data.envs.find((e) => e.kind === 'dev');
api.saveConnection({ id: '', envId: env.id, name: 'app-01', type: 'ssh', host: '127.0.0.1', port: PORT, username: 'test', jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0 }, 'test');
s.save(); s.lock();
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) {
  ipcMain.handle('api:' + m, async (_e, ...a) => { try { return { ok: true, value: await api[m](...a) }; } catch (e) { return { ok: false, error: e.message }; } });
}
for (const ch of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'dlg:saveFile', 'diag', 'os:openLocal', 'os:showItem', 'bg:read', 'bg:pick', 'bg:clear', 'update:info', 'tools:hashFile', 'tools:pickHashFile', 'tools:saveBytes']) ipcMain.handle(ch, () => null);

const out = path.join(__dirname, 'shots43'); fs.mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = async (n) => { await wait(400); fs.writeFileSync(path.join(out, n + '.png'), (await win.webContents.capturePage()).toPNG()); };
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&(!t||x.textContent.includes(t)));const setv=(el,v)=>{el.value=v;el.dispatchEvent(new Event('input',{bubbles:true}))};${code}})()`).catch((e) => { console.log('JSERR ' + String(e).slice(0, 300)); return 'ERR'; });

app.whenReady().then(async () => {
  win = new BrowserWindow({ width: 1520, height: 920, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  win.webContents.on('console-message', (_e, l, m) => { if (l >= 2) console.log('CONSOLE ' + m.slice(0, 250)); });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(800);
  await js(`localStorage.clear();const pw=document.querySelector('.lock input');if(pw){pw.value='demo-master';document.querySelector('.lock .btn.pri').click();}await s(2200);`);
  const res = {};

  // Open the SSH connection (real session against servers.js).
  await js(`[...document.querySelectorAll('.rail>.rb')].find(x=>x.title&&x.title.includes('项目')).click();await s(600);
    let card;for(let i=0;i<20&&!card;i++){card=[...document.querySelectorAll('.pp-card')].find(x=>x.offsetParent&&x.textContent.includes('app-01'));if(!card)await s(150);}
    card.querySelector('.pp-open').click();await s(3500);`);
  // 0.34+: header strip (.ctool) replaced the floating .term-tools; 探测 is a side tab.
  res.connected = await js(`return document.querySelector('.pane.on > .ctool')!==null && document.querySelector('.tab .dot')?.className`);
  res.toolbar = await js(`return [...document.querySelectorAll('.pane.on > .ctool .r button')].map(b=>b.title||b.textContent)`);

  // ---- 探测 side panel
  await js(`q('.pane.on .side-tabs [role=tab]','探测').click();await s(900);`);
  res.sideSeg = await js(`return [...document.querySelectorAll('.pane.on .side-tabs [role=tab]')].map(x=>x.textContent+(x.getAttribute('aria-selected')==='true'?'*':''))`);
  res.sidePrefill = await js(`return [document.querySelector('.sftp-probe .np-host')?.value, document.querySelector('.sftp-probe .np-ports')?.value]`);
  res.sideFrom = await js(`return [...document.querySelectorAll('.sftp-probe .np-fromwrap .tl-seg span')].map(x=>x.textContent+(x.classList.contains('on')?'*':''))`);
  await shot('01-side-probe');

  // Ping from the server (the test server answers the real ping script)
  await js(`q('.sftp-probe .np-fromwrap .tl-seg span','app-01').click();await s(500);
    setv(document.querySelector('.sftp-probe .np-host'),'172.16.28.131');await s(150);
    q('.sftp-probe .np-btns .btn','Ping 4 次').click();`);
  await wait(7000);
  res.sidePingKpi = await js(`return document.querySelector('.sftp-probe .np-kpi')?.innerText.replace(/\\n/g,' | ')`);
  res.sidePingLog = await js(`return document.querySelector('.sftp-probe .np-log')?.innerText.split('\\n')[0]`);
  res.sideBand = await js(`return document.querySelector('.sftp-probe .np-from')?.innerText.replace(/\\n/g,' ')`);
  await shot('02-side-ping-remote');

  // Ports from the server
  await js(`q('.sftp-probe .np-seg .tl-seg span','端口').click();await s(300);
    setv(document.querySelector('.sftp-probe .np-ports'),'22, 3306, 9092, 8848');await s(150);
    q('.sftp-probe .np-btns .btn','开始探测').click();await s(2500);`);
  res.sidePorts = await js(`return [...document.querySelectorAll('.sftp-probe .np-tbl .np-tr')].map(r=>r.innerText.replace(/\\n/g,' | '))`);
  await shot('03-side-ports-remote');

  // Listening ports on that server
  await js(`q('.sftp-probe .np-bar .btn','查这台服务器在监听哪些端口').click();await s(2500);`);
  res.sideListen = await js(`return [document.querySelector('.sftp-probe .np-lab')?.innerText, ...[...document.querySelectorAll('.sftp-probe .np-tbl .np-tr')].map(r=>r.innerText.replace(/\\n/g,' | '))]`);
  await shot('04-side-listen');

  // DNS from the server
  await js(`q('.sftp-probe .np-seg .tl-seg span','DNS').click();await s(300);
    setv(document.querySelector('.sftp-probe .np-host'),'nacos.example.com');await s(150);
    q('.sftp-probe .np-btns .btn','解析').click();await s(2000);`);
  res.sideDns = await js(`return document.querySelector('.sftp-probe .np-kv')?.innerText.replace(/\\n/g,' | ')`);
  await shot('05-side-dns');

  // 送到工具箱 carries the target over
  await js(`q('.sftp-probe .np-bar .btn','送到工具箱').click();await s(1500);`);
  res.handoff = await js(`return [document.querySelector('.tl-it.on')?.textContent, document.querySelector('.tl-work .np-host')?.value, [...document.querySelectorAll('.tl-work .np-fromwrap .tl-seg span')].map(x=>x.textContent+(x.classList.contains('on')?'*':''))]`);
  await shot('06-handoff-toolbox');

  // 文件 / 监控 still work after adding a third side panel
  await js(`const tab=[...document.querySelectorAll('.tab')].find(t=>t.textContent.includes('app-01'));tab.click();await s(600);q('.pane.on .side-tabs [role=tab]','文件').click();await s(900);`);
  res.filesBack = await js(`return [document.querySelector('.sftp-files')?.style.display, document.querySelector('.sftp-probe')?.style.display, document.querySelectorAll('.sftp-files .list .f, .sftp-files .list > div').length]`);
  await shot('07-files-still-ok');
  await js(`q('.pane.on .side-tabs [role=tab]','监控').click();await s(3000);`);
  res.monitorBack = await js(`return [document.querySelector('.mon')!==null, document.querySelector('.sftp-probe')?.style.display]`);
  await shot('08-monitor-still-ok');

  console.log(JSON.stringify(res, null, 1));
  await wait(300);
  app.quit();
});
