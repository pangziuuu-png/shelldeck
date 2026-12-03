// Render the user's new full-app design (Open Design project) to PNGs, offline.
const { app, BrowserWindow, session } = require('electron');
const fs = require('fs'), path = require('path');
const SRC = 'C:/Users/Administrator/AppData/Roaming/Open Design/namespaces/release-stable-win/data/projects/730ba5aa-d1f8-4b28-b369-e59c46d9cf3b/index.html';
const OUT = path.join(__dirname, 'od2');
fs.mkdirSync(OUT, { recursive: true });
app.disableHardwareAcceleration();
setTimeout(() => { console.log('TIMEOUT'); app.exit(1); }, 90000);
app.whenReady().then(async () => {
  // Offline: block anything that isn't local.
  session.defaultSession.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !/^(file|data|devtools):/.test(d.url) }));
  // The desktop here is 1024 wide; lay the page out at 1600x960 CSS px and capture it scaled.
  const w = new BrowserWindow({ width: 1000, height: 600, show: false, webPreferences: { offscreen: true, zoomFactor: 0.625 } });
  w.webContents.on('console-message', (_e, l, m) => { if (l >= 2) console.log('CONSOLE ' + m.slice(0, 200)); });
  await w.loadFile(SRC);
  w.webContents.setZoomFactor(0.625);
  await new Promise((r) => setTimeout(r, 2500));
  // What screens does it offer? Look for a nav / screen switcher.
  const info = await w.webContents.executeJavaScript(`(() => {
    const pick = (sel) => [...document.querySelectorAll(sel)].map(e => (e.textContent || '').trim().slice(0, 24)).filter(Boolean);
    return { title: document.title, h: document.body.scrollHeight,
      rail: pick('.rail > *'), tabs: pick('.tabs .tab'),
      frames: [...document.querySelectorAll('[data-frame], .frame, section[id]')].map(e => e.id || e.dataset.frame).filter(Boolean).slice(0, 40) };
  })()`);
  console.log('INFO ' + JSON.stringify(info));
  const shot = async (name) => { await new Promise((r) => setTimeout(r, 500)); fs.writeFileSync(path.join(OUT, name + '.png'), (await w.webContents.capturePage()).toPNG()); };
  await shot('00-first');
  // Click each rail item and capture.
  const rail = await w.webContents.executeJavaScript(`[...document.querySelectorAll('.rail > *')].length`);
  for (let i = 0; i < Math.min(rail, 14); i++) {
    const label = await w.webContents.executeJavaScript(`(() => { const e = document.querySelectorAll('.rail > *')[${i}]; if (!e) return null; e.click(); return (e.title || e.textContent || '').trim().slice(0, 20) || 'item${i}'; })()`);
    if (!label) continue;
    await shot(`r${String(i).padStart(2, '0')}-${label.replace(/[^\w\u4e00-\u9fff]+/g, '')}`);
  }
  // The last rail item locked the app: unlock (the mock accepts any 4+ chars) before the tabs.
  await w.webContents.executeJavaScript(`(async()=>{const i=document.querySelector('#lockT')?.closest('div')?.parentElement?.querySelector('input')||document.querySelector('input[type=password]');if(i){i.value='demo';i.dispatchEvent(new Event('input',{bubbles:true}));i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));const b=[...document.querySelectorAll('button')].find(x=>x.textContent.includes('解锁'));b&&b.click();}await new Promise(r=>setTimeout(r,800));})()`);
  // Connection tabs (SSH / MySQL / Redis) as designed.
  const nTabs = await w.webContents.executeJavaScript(`document.querySelectorAll('.tabs .tab').length`);
  for (let i = 0; i < nTabs; i++) {
    const label = await w.webContents.executeJavaScript(`(() => { const e = document.querySelectorAll('.tabs .tab')[${i}]; if (!e) return null; e.click(); return (e.textContent || '').trim().slice(0, 24); })()`);
    if (label) await shot(`t${i}-${label.replace(/[^\w一-鿿]+/g, '')}`);
  }
  console.log('DONE');
  app.exit(0);
});
