// Selection visibility, measured inside the page instead of by screen coordinates:
// getComputedStyle of ::selection on the URL input and the code editor textarea. Both sit
// transparently over a highlight layer, so the selection background must be translucent
// (alpha < 1) or it paints over the text the user is trying to read.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api } = require(path.join(APP, 'main', 'api'));
app.disableHardwareAcceleration();
const s = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 's47b-')));
s.unlock('demo-master');
let win;
const api = new Api(s, (ch, ...a) => win && !win.isDestroyed() && win.webContents.send(ch, ...a));
api.saveProject({ name: 'liteaiss', code: 'LITEAISS' });
s.save(); s.lock();
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) ipcMain.handle('api:' + m, async (_e, ...a) => { try { return { ok: true, value: await api[m](...a) }; } catch (e) { return { ok: false, error: e.message }; } });
for (const ch of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem', 'bg:read', 'bg:pick', 'bg:clear', 'update:info']) ipcMain.handle(ch, () => null);
const out = path.join(__dirname, 'shots47'); fs.mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const setv=(el,v)=>{el.value=v;el.dispatchEvent(new Event('input',{bubbles:true}))};${code}})()`).catch((e) => 'JSERR ' + String(e).slice(0, 180));

app.whenReady().then(async () => {
  win = new BrowserWindow({ width: 1400, height: 820, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(800);
  await js(`localStorage.clear();const pw=document.querySelector('.lock input');if(pw){pw.value='demo-master';document.querySelector('.lock .btn.pri').click();}await s(2200);`);
  await js(`const n=document.querySelector('.side .grp.api-node');if(n)n.click();await s(1600);`);
  const res = {};
  for (const theme of ['dark', 'light']) {
    await js(`document.documentElement.setAttribute('data-theme','${theme}');await s(400);`);
    // Fill both editors so the elements exist, then read ::selection for each.
    res[theme] = await js(`
      const u = document.querySelector('.ap-url');
      if (u) setv(u, 'https://10.255.60.221:10002/api/v3/linglong/search/list');
      // A GET has no body editor: switch the method to POST, then open Body and pick JSON.
      const m = document.querySelector('select.ap-bar-m') || [...document.querySelectorAll('select')].find(x => [...x.options].some(o => o.value === 'POST'));
      if (m) { m.value = 'POST'; m.dispatchEvent(new Event('change', { bubbles: true })); }
      await s(500);
      const leaf = (t) => [...document.querySelectorAll('span,div,button')].find(x => x.offsetParent && x.children.length === 0 && x.textContent.trim() === t);
      leaf('Body')?.click(); await s(600);
      leaf('JSON')?.click(); await s(600);
      let t = null;
      for (let i = 0; i < 20 && !t; i++) { t = document.querySelector('.ce-ta'); if (!t) await s(150); }
      if (t) setv(t, '{"pageInfo":{"pageNo":1,"pageSize":8}}');
      await s(300);
      const info = (el, name) => {
        if (!el) return { name, found: false };
        const sel = getComputedStyle(el, '::selection');
        const lay = getComputedStyle(el).color;
        const bg = sel.backgroundColor;
        const alpha = (bg.match(/rgba?\\(([^)]+)\\)/) || [,''])[1].split(',').map(x=>parseFloat(x))[3];
        return { name, found: true, spellcheck: el.getAttribute('spellcheck'), selBg: bg, selColor: sel.color, inputColor: lay,
                 translucent: bg.startsWith('rgba') && alpha !== undefined && alpha < 1 };
      };
      // Re-query: switching to POST redraws the request panel, so the earlier input is detached.
      return [info(document.querySelector('.ap-url'), 'ap-url'), info(t, 'ce-ta')];`);
  }
  await js(`document.documentElement.setAttribute('data-theme','dark');await s(300);`);
  // Also capture the URL row as a picture, measured from the element itself.
  const box = await js(`const u=document.querySelector('.ap-url');u.focus();u.setSelectionRange(8,34);await s(500);const r=u.getBoundingClientRect();return {x:Math.round(r.left),y:Math.round(r.top),w:Math.round(Math.min(r.width,420)),h:Math.round(r.height)}`);
  if (typeof box === 'object') {
    // Capture the full page, then crop: capturePage(rect) is unreliable with display scaling.
    const full = await win.webContents.capturePage();
    const sz = full.getSize();
    const [cw, ch] = await win.webContents.executeJavaScript('[window.innerWidth, window.innerHeight]');
    const k = sz.width / cw;
    const crop = full.crop({ x: Math.round(box.x * k), y: Math.round(box.y * k), width: Math.round(box.w * k), height: Math.round(box.h * k) });
    fs.writeFileSync(path.join(out, 'url-selected.png'), crop.resize({ width: Math.round(box.w * 2), height: Math.round(box.h * 2), quality: 'best' }).toPNG());
    res.box = { ...box, scale: k, page: [cw, ch], image: sz };
  } else res.box = box;
  // And the JSON body with a selection.
  const tb = await js(`const t=document.querySelector('.ce-ta');t.focus();t.setSelectionRange(2,26);await s(500);const r=t.parentElement.getBoundingClientRect();return {x:Math.round(r.left),y:Math.round(r.top),w:Math.round(Math.min(r.width,460)),h:Math.round(Math.min(r.height,70))}`);
  if (typeof tb === 'object') {
    const full = await win.webContents.capturePage();
    const [cw] = await win.webContents.executeJavaScript('[window.innerWidth]');
    const k = full.getSize().width / cw;
    const crop = full.crop({ x: Math.round(tb.x * k), y: Math.round(tb.y * k), width: Math.round(tb.w * k), height: Math.round(tb.h * k) });
    fs.writeFileSync(path.join(out, 'body-selected.png'), crop.resize({ width: tb.w * 2, height: tb.h * 2, quality: 'best' }).toPNG());
  }
  fs.writeFileSync(path.join(__dirname, '_s47b.json'), JSON.stringify(res, null, 1));
  app.quit();
});
