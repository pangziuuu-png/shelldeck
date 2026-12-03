// Monitor table width stability + column drag (user 2026-11-28).
// Real MonitorPanel fed with samples whose numbers change width (99 MB <-> 100 MB, 9.9% <-> 10.0%);
// real gridified table rebuilt every 3 s while a column is dragged with real mouse input.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), path = require('path');
app.disableHardwareAcceleration();
setTimeout(() => { console.log('TIMEOUT'); app.exit(1); }, 100000);
let n = 0;
const sample = () => {
  n++;
  const big = n % 2 === 0;
  return {
    ok: true, at: Date.now(),
    host: { name: 'tai', os: 'openEuler 22.03 LTS', kernel: '5.10.0', cores: 64, uptimeSec: 2000000 },
    load: [10.89, 8.61, 5.41], cpuPct: 5,
    mem: { totalKb: 262144000, availKb: 207618048, usedPct: 21, swapTotalKb: 0, swapUsedKb: 0 },
    net: [{ iface: 'enp125s0f0', rxBps: 1024, txBps: 54000 }],
    disks: [{ mount: '/', dev: '/dev/sda1', sizeKb: 1e9, usedKb: 4e8, availKb: 173015040, pct: big ? 100 : 9, inodePct: 1 }],
    procsCpu: [
      { pid: 4137, cpu: big ? 100.0 : 9.9, rssKb: big ? 102400 : 101376, name: 'coma' },
      { pid: 1959192, cpu: 11.3, rssKb: 37888, name: 'mediamtx' },
      { pid: 1871073, cpu: 7.8, rssKb: big ? 1048576 * 10 : 80896, name: 'vcmd' },
    ],
    procsMem: [], tcp: { total: 1033, estab: 900, timeWait: 86 }, listen: [], findings: [],
  };
};
ipcMain.handle('api:monitorSample', () => ({ ok: true, value: sample() }));
const checks = [];
const ok = (nm, c, d) => { checks.push({ nm, pass: !!c }); console.log((c ? 'PASS ' : 'FAIL ') + nm + (c ? '' : '  ' + JSON.stringify(d).slice(0, 500))); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
app.whenReady().then(async () => {
  const pre = path.join(__dirname, 'mon-preload.js');
  fs.writeFileSync(pre, "const { contextBridge, ipcRenderer } = require('electron'); contextBridge.exposeInMainWorld('sd', { call: (m, ...a) => ipcRenderer.invoke('api:' + m, ...a) });");
  const win = new BrowserWindow({ width: 1000, height: 660, show: true, webPreferences: { preload: pre, contextIsolation: true, sandbox: false } });
  win.webContents.on('console-message', (_e, l, m) => { if (l >= 2) console.log('CONSOLE ' + m.slice(0, 200)); });
  await win.loadFile(path.join(__dirname, 'montest-dist', 'index.html'));
  const js = (c) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));${c}})()`).catch((e) => { console.log('JSERR ' + String(e).slice(0, 300)); return 'ERR'; });
  await js(`for(let i=0;i<50&&!window.__ready;i++)await s(100);window.__panel.setSession('x');`);
  await wait(500);
  // ---- 1. width stability across several refreshes (numbers change length each time)
  await js(`for(const k of ['mon-proc','mon-disk','mon-listen'])localStorage.removeItem('sd.cols.'+k);`);
  const widths = [];
  for (let i = 0; i < 4; i++) {
    await wait(3200);
    widths.push(await js(`return [...document.querySelectorAll('.mon-tbl')].map(t=>[...t.rows[0].cells].map(c=>Math.round(c.getBoundingClientRect().width)).join(','))`));
  }
  ok('monitor columns keep the same width while numbers change', widths.every((w) => JSON.stringify(w) === JSON.stringify(widths[0])), widths);
  ok('monitor tables are draggable grids', (await js(`return document.querySelectorAll('.mon-tbl.dg').length + '/' + document.querySelectorAll('.mon-tbl').length + '/' + (document.querySelectorAll('.mon-tbl .dg-rz').length > 0)`)) === '2/2/true', await js(`return document.querySelectorAll('.mon-tbl.dg').length`));
  // Long text is cut with … and shows in full on hover.
  const hover = await js(`const t=document.querySelector('.mon-tbl');const c=t.rows[1].cells[1];c.textContent='java -Xmx8g -jar /opt/very/long/path/to/application-server.jar';c.removeAttribute('title');c.dispatchEvent(new MouseEvent('mouseover',{bubbles:true}));await s(50);return {cut:c.scrollWidth>c.clientWidth, title:c.title}`);
  ok('long text cut with … shows full text on hover', hover.cut && hover.title.startsWith('java -Xmx8g'), hover);
  // Drag the monitor 进程 column wider; it must stay after the next refresh.
  const mh = await js(`const t=document.querySelector('.mon-tbl');const rz=t.rows[0].cells[1].querySelector('.dg-rz').getBoundingClientRect();return {x:rz.left+rz.width/2,y:rz.top+rz.height/2,w:Math.round(t.rows[0].cells[1].getBoundingClientRect().width)}`);
  {
    const send = (type, x, y, extra = {}) => win.webContents.sendInputEvent({ type, x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1, ...extra });
    send('mouseMove', mh.x, mh.y); await wait(50); send('mouseDown', mh.x, mh.y); await wait(50);
    for (let i = 1; i <= 6; i++) { send('mouseMove', mh.x + i * 10, mh.y, { modifiers: ['leftButtonDown'] }); await wait(40); }
    send('mouseUp', mh.x + 60, mh.y); await wait(3500); // wait for the next refresh
  }
  const mw = await js(`const t=document.querySelector('.mon-tbl');return Math.round(t.rows[0].cells[1].getBoundingClientRect().width)`);
  ok('monitor column drag works and survives the 3 s refresh', Math.abs(mw - (mh.w + 60)) <= 2, { before: mh.w, after: mw });
  fs.writeFileSync(path.join(__dirname, 'shots53', 'mon-stable.png'), (await win.webContents.capturePage()).toPNG());

  // ---- 2. drag a grid column with real mouse events while the table is rebuilt underneath
  await js(`localStorage.removeItem('sd.cols.t-drag');window.__rebuildGrid(0);await s(300);`);
  const k = (await win.webContents.capturePage()).getSize().width / (await js(`return innerWidth`));
  const h0 = await js(`const t=document.querySelector('table.dg[data-grid-key=t-drag]');const rz=t.rows[0].cells[0].querySelector('.dg-rz').getBoundingClientRect();return {x:rz.left+rz.width/2,y:rz.top+rz.height/2,w0:[...t.rows[0].cells].map(c=>Math.round(c.getBoundingClientRect().width))}`);
  const send = (type, x, y, extra = {}) => win.webContents.sendInputEvent({ type, x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1, ...extra });
  send('mouseMove', h0.x, h0.y); await wait(50);
  send('mouseDown', h0.x, h0.y); await wait(50);
  for (let i = 1; i <= 10; i++) { send('mouseMove', h0.x + i * 8, h0.y, { modifiers: ['leftButtonDown'] }); await wait(40); }
  // Rebuild the table mid-drag (as live data does), then keep moving.
  await js(`window.__rebuildGrid(1);await s(150);`);
  for (let i = 11; i <= 15; i++) { send('mouseMove', h0.x + i * 8, h0.y, { modifiers: ['leftButtonDown'] }); await wait(40); }
  send('mouseUp', h0.x + 120, h0.y); await wait(300);
  const after = await js(`const t=document.querySelector('table.dg[data-grid-key=t-drag]');return {w:[...t.rows[0].cells].map(c=>Math.round(c.getBoundingClientRect().width)), dragging:document.body.classList.contains('sd-dragging-x'), tips:document.querySelectorAll('.dg-tip').length, saved: JSON.parse(localStorage.getItem('sd.cols.t-drag')||'{}')}`);
  ok('drag never gets stuck (cursor + tooltip cleaned up after rebuild mid-drag)', !after.dragging && after.tips === 0, after);
  ok('dragged column follows the mouse 1:1 and keeps its width after rebuild (+120px)', Math.abs(after.w[0] - (h0.w0[0] + 120)) <= 2 && after.saved['时间'] === after.w[0], { before: h0.w0, after: after.w, saved: after.saved });
  // The middle column must not move; the last one gives up its slack (the table keeps filling the pane).
  ok('neighbour column unchanged; last column absorbs the change', after.w[1] === h0.w0[1] && Math.abs(after.w[2] - (h0.w0[2] - 120)) <= 2, { before: h0.w0, after: after.w });
  // ---- 3. narrowing works and stops at the minimum
  await js(`window.__rebuildGrid(2);await s(300);`);
  const h1 = await js(`const t=document.querySelector('table.dg[data-grid-key=t-drag]');const rz=t.rows[0].cells[0].querySelector('.dg-rz').getBoundingClientRect();return {x:rz.left+rz.width/2,y:rz.top+rz.height/2,w:Math.round(t.rows[0].cells[0].getBoundingClientRect().width)}`);
  send('mouseMove', h1.x, h1.y); await wait(50); send('mouseDown', h1.x, h1.y); await wait(50);
  for (let i = 1; i <= 20; i++) { send('mouseMove', h1.x - i * 15, h1.y, { modifiers: ['leftButtonDown'] }); await wait(30); }
  send('mouseUp', h1.x - 300, h1.y); await wait(300);
  const nar = await js(`const t=document.querySelector('table.dg[data-grid-key=t-drag]');return Math.round(t.rows[0].cells[0].getBoundingClientRect().width)`);
  ok('narrowing stops at the 40px minimum, follows the mouse', nar === 40, { from: h1.w, to: nar });
  // ---- 4. a drag ended by losing window focus doesn't leave the resize cursor on
  const h2 = await js(`const t=document.querySelector('table.dg[data-grid-key=t-drag]');const rz=t.rows[0].cells[1].querySelector('.dg-rz').getBoundingClientRect();return {x:rz.left+rz.width/2,y:rz.top+rz.height/2}`);
  send('mouseMove', h2.x, h2.y); await wait(50); send('mouseDown', h2.x, h2.y); await wait(50);
  send('mouseMove', h2.x + 30, h2.y, { modifiers: ['leftButtonDown'] }); await wait(80);
  await js(`window.dispatchEvent(new Event('blur'));await s(100);`);
  ok('blur mid-drag releases the drag', (await js(`return document.body.classList.contains('sd-dragging-x')`)) === false, null);
  send('mouseUp', h2.x + 30, h2.y);
  void k;
  console.log(`DONE ${checks.filter((x) => x.pass).length}/${checks.length}`);
  app.quit();
});
