// Selection visibility (user screenshot: selected text in the API URL bar / JSON body was invisible).
// Both are a transparent <input>/<textarea> over a highlight layer, so ::selection must be
// translucent. Selects text in each and samples pixels: the glyph colour must still differ from the
// highlight background, i.e. the text is still readable.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api } = require(path.join(APP, 'main', 'api'));
app.disableHardwareAcceleration();
const s = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 's47-')));
s.unlock('demo-master');
let win;
const api = new Api(s, (ch, ...a) => win && !win.isDestroyed() && win.webContents.send(ch, ...a));
api.saveProject({ name: 'liteaiss', code: 'LITEAISS' });
s.save(); s.lock();
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) ipcMain.handle('api:' + m, async (_e, ...a) => { try { return { ok: true, value: await api[m](...a) }; } catch (e) { return { ok: false, error: e.message }; } });
for (const ch of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem', 'bg:read', 'bg:pick', 'bg:clear', 'update:info']) ipcMain.handle(ch, () => null);
const out = path.join(__dirname, 'shots47'); fs.mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&(!t||x.textContent.includes(t)));const setv=(el,v)=>{el.value=v;el.dispatchEvent(new Event('input',{bubbles:true}))};${code}})()`).catch((e) => { console.log('JSERR ' + String(e).slice(0, 200)); return 'ERR'; });

/** Distinct colours in a region: >=3 means glyphs are still drawn over the highlight. */
async function colours(x, y, w, h, name) {
  const img = await win.webContents.capturePage({ x, y, width: w, height: h });
  fs.appendFileSync(path.join(out, 'regions.txt'), `${name} x=${x} y=${y} w=${w} h=${h}
`);
  fs.writeFileSync(path.join(out, name + '.png'), img.resize({ width: w * 3, height: h * 3, quality: 'best' }).toPNG());
  const bmp = img.getBitmap();
  const seen = new Map();
  for (let i = 0; i < bmp.length; i += 4) {
    const k = `${bmp[i]},${bmp[i + 1]},${bmp[i + 2]}`;
    seen.set(k, (seen.get(k) ?? 0) + 1);
  }
  const top = [...seen.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4);
  // Contrast between the two most common colours (background vs glyph).
  const px = (k) => k.split(',').map(Number);
  const lum = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  const d = top.length > 1 ? Math.abs(lum(px(top[0][0])) - lum(px(top[1][0]))) : 0;
  return { distinct: seen.size, top: top.map(([k, n]) => `${k} x${n}`), contrast: Math.round(d) };
}

app.whenReady().then(async () => {
  win = new BrowserWindow({ width: 1400, height: 820, show: true, focusable: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  win.setContentSize(1400, 820);
  win.show(); win.focus();
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(800);
  await js(`localStorage.clear();const pw=document.querySelector('.lock input');if(pw){pw.value='demo-master';document.querySelector('.lock .btn.pri').click();}await s(2200);`);
  const res = {};
  for (const theme of ['dark', 'light']) {
    await js(`document.documentElement.setAttribute('data-theme','${theme}');await s(300);`);
    // Open the API tab from the tree (接口 node) and fill the URL + JSON body.
    // The project starts expanded, so .grp.api-node is already there; clicking the project header
    // would COLLAPSE it and remove the node, so go straight for it.
    await js(`const n=document.querySelector('.side .grp.api-node');if(n)n.click();await s(1600);`);
    await js(`const b=[...document.querySelectorAll('button,.btn')].find(x=>x.offsetParent&&/新建请求/.test(x.textContent));b&&b.click();await s(1000);`);
    const u = await js(`const i=document.querySelector('.ap-url');if(!i)return 'no-url';setv(i,'https://10.255.60.221:10002/api/v3/linglong/search/list');i.focus();i.setSelectionRange(8,40);await s(400);const r=i.getBoundingClientRect();return {x:Math.round(r.left+10),y:Math.round(r.top+(r.height-14)/2),w:170,h:14}`);
    res[theme + 'Url'] = typeof u === 'string' ? u : await colours(u.x, u.y, u.w, u.h, `${theme}-url`);
    const t = await js(`const ta=document.querySelector('.ce-ta');if(!ta)return 'no-body';setv(ta,'{"pageInfo":{"pageNo":1,"pageSize":8},"structs":["男"]}');ta.focus();ta.setSelectionRange(1,30);await s(400);const r=ta.getBoundingClientRect();return {x:Math.round(r.left+10),y:Math.round(r.top+11),w:200,h:14}`);
    res[theme + 'Body'] = typeof t === 'string' ? t : await colours(t.x, t.y, t.w, t.h, `${theme}-body`);
    fs.writeFileSync(path.join(out, `${theme}-full.png`), (await win.webContents.capturePage()).toPNG());
  }
  console.log(JSON.stringify(res, null, 1));
  app.quit();
});
