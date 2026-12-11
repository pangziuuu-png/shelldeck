import { app, BrowserWindow, ipcMain, dialog, shell, powerMonitor } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { Store } from './store';
import { Api, GuardBlocked } from './api';
import { Appearance, isSlot } from './appearance';
import { ProjectSecretLocked, NeedPassword } from './projectlock';
import { PackageClient } from './pkgs';
import { Updater } from './updater';
import { TeamClient } from './team';
import iconv from 'iconv-lite';
import { repairMojibake, type Enc } from './tools2';
import { parseCertificates } from './certparse';

import { planDataDir, migrate } from './datadir';
/** Portable build (electron-builder sets PORTABLE_EXECUTABLE_DIR) or a data folder / flag next to the exe. */
function isPortable() {
  const exeDir = process.env.PORTABLE_EXECUTABLE_DIR ?? path.dirname(app.getPath('exe'));
  return !!process.env.PORTABLE_EXECUTABLE_DIR || fs.existsSync(path.join(exeDir, 'portable.flag'));
}
let updater: Updater | undefined;

/**
 * One data folder for the installed and the portable build (datadir.ts, user report 2026-12-04).
 * USB-stick mode (data next to the exe) only with a portable.flag file there.
 * Resolved once per start; old portable data is copied over the first time.
 */
let dataDirCache: string | undefined;
/** Set when this start moved data, so the window can say so once. */
let migratedFrom: string | undefined;
function dataDir(): string {
  if (dataDirCache) return dataDirCache;
  const exeDir = process.env.PORTABLE_EXECUTABLE_DIR ?? path.dirname(app.getPath('exe'));
  const standard = path.join(app.getPath('userData'), 'data');
  // Where earlier portable runs may have left data: next to this exe, and next to the exe the
  // desktop folder usually holds (copied there by tools/copy-release.js).
  // SHELLDECK_TEST_OLD_DATA: test-only, an extra old folder to look in (the e2e test points the
  // standard folder at a temp --user-data-dir and must never see the real desktop).
  const candidates = process.env.SHELLDECK_TEST_OLD_DATA
    ? [process.env.SHELLDECK_TEST_OLD_DATA]
    : [path.join(app.getPath('desktop'), 'shelldeck', 'ShellDeckData'), path.join(app.getPath('downloads'), 'ShellDeckData')];
  const plan = planDataDir({ standard, exeDir, portableBuild: !!process.env.PORTABLE_EXECUTABLE_DIR, testDir: process.env.SHELLDECK_TEST_DATA_DIR, candidates });
  if (plan.kind === 'migrate') {
    try { migrate(plan.from, plan.dir); migratedFrom = plan.from; }
    catch (e) {
      // Never start on an empty store because the copy failed: use the old folder as it is.
      console.error('data migration failed', e);
      dataDirCache = plan.from;
      return plan.from;
    }
  }
  dataDirCache = plan.dir;
  return plan.dir;
}

let win: BrowserWindow | null = null;
let api: Api;

/** build/icon.png: copied to resources/ when packaged, read from the repo in development. */
function appIcon(): string | undefined {
  const p = app.isPackaged ? path.join(process.resourcesPath, 'icon.png') : path.join(__dirname, '..', '..', 'build', 'icon.png');
  return fs.existsSync(p) ? p : undefined;
}

function createWindow() {
  win = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1100,
    minHeight: 680,
    backgroundColor: '#0f1115',
    title: 'ShellDeck',
    // Window / taskbar icon. Packaged: the exe already carries build/icon.ico; this also covers
    // running from source, where the exe is electron.exe with Electron's own icon.
    icon: appIcon(),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.loadFile(path.join(__dirname, '../renderer/index.html'));
  // Never navigate the app window; open links externally.
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(({ url, frameName }) => {
    // Tab pop-out windows (renderer/popout.ts): an about:blank window the renderer fills with an
    // existing tab. Only that exact shape is allowed; everything else stays denied.
    if (url === 'about:blank' && /^sd-pop-[\w:.-]{1,120}$/.test(frameName)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          minWidth: 480, minHeight: 320, backgroundColor: '#0f1115', icon: appIcon(), autoHideMenuBar: true, title: 'ShellDeck',
          webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
        },
      };
    }
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  // Pop-out windows: same rules as the main window (never navigate, links open externally).
  win.webContents.on('did-create-window', (child) => {
    child.webContents.on('will-navigate', (e) => e.preventDefault());
    child.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:/.test(url)) shell.openExternal(url);
      return { action: 'deny' };
    });
  });
}

/**
 * Started by a portable self-update (Updater.restartPortable): the old process is still shutting
 * down and may be flushing the store. Wait for it to exit before this one opens the data folder, so
 * the two never write it at the same time. Bounded, so a stuck old process can't block startup.
 */
async function waitForPreviousInstance() {
  const pid = Number(process.env.SHELLDECK_RESTARTED_FROM);
  delete process.env.SHELLDECK_RESTARTED_FROM;
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return;
  const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
  for (let i = 0; i < 100 && alive(); i++) await new Promise((r) => setTimeout(r, 100));
}

// One running copy per data folder: a second launch (double-click, shortcut) focuses the first one.
// Skipped while a self-update hands over, where the old process holds the lock until it quits.
const handingOver = !!process.env.SHELLDECK_RESTARTED_FROM;
if (!handingOver && !process.env.SHELLDECK_TEST_DATA_DIR && !process.env.SHELLDECK_TEST_OLD_DATA && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });
}

app.whenReady().then(async () => {
  await waitForPreviousInstance();
  if (handingOver) app.requestSingleInstanceLock();
  api = new Api(new Store(dataDir()), (ch, ...args) => win?.webContents.send(ch, ...args));
  // Open edit copies with the user's default app. shell.openPath returns an error string on failure.
  api.openPath = async (p) => {
    const err = await shell.openPath(p);
    if (err) throw new Error(`无法打开本地编辑器：${err}`);
  };
  api.dialogs = {
    openFiles: async () => {
      const r = await dialog.showOpenDialog(win!, { title: 'rz：选择要上传到服务器的文件', properties: ['openFile', 'multiSelections'] });
      return r.canceled ? [] : r.filePaths;
    },
    saveFile: async (name) => {
      const r = await dialog.showSaveDialog(win!, { title: 'sz：保存服务器发来的文件', defaultPath: name });
      return r.canceled || !r.filePath ? null : r.filePath;
    },
    pickDir: async (title, defaultPath) => {
      const r = await dialog.showOpenDialog(win!, { title, defaultPath, buttonLabel: '选择此文件夹', properties: ['openDirectory', 'createDirectory'] });
      return r.canceled ? null : r.filePaths[0] ?? null;
    },
    openPack: async () => {
      const r = await dialog.showOpenDialog(win!, { title: '导入项目包', properties: ['openFile'], filters: [{ name: 'ShellDeck 项目包', extensions: ['sdpack'] }, { name: '所有文件', extensions: ['*'] }] });
      return r.canceled ? null : r.filePaths[0] ?? null;
    },
    showItem: (file) => shell.showItemInFolder(file),
    pickFiles: async (title) => {
      const r = await dialog.showOpenDialog(win!, { title, properties: ['openFile', 'multiSelections'] });
      return r.canceled ? [] : r.filePaths;
    },
  };

  // Every Api method is callable as `api:<name>`. Errors carry a code so the UI
  // can distinguish a guard block (show confirm dialog) from a real failure.
  const methods = Object.getOwnPropertyNames(Api.prototype).filter((m) => m !== 'constructor');
  for (const m of methods) {
    ipcMain.handle(`api:${m}`, async (_e, ...args) => {
      try {
        return { ok: true, value: await (api as any)[m](...args) };
      } catch (e: any) {
        if (e instanceof GuardBlocked) {
          return { ok: false, error: e.message, guard: { readOnly: e.readOnly, reason: e.verdict.reason } };
        }
        // Project lock / ask-password: the UI shows the right password prompt and retries.
        if (e instanceof ProjectSecretLocked) return { ok: false, error: e.message, projectLocked: e.projectId };
        if (e instanceof NeedPassword) return { ok: false, error: e.message, needPassword: true };
        return { ok: false, error: e?.message ?? String(e) };
      }
    });
  }

  ipcMain.handle('dlg:openFiles', async () => {
    const r = await dialog.showOpenDialog(win!, { properties: ['openFile', 'multiSelections'] });
    return r.canceled ? [] : r.filePaths;
  });
  ipcMain.handle('dlg:openText', async () => {
    const r = await dialog.showOpenDialog(win!, { properties: ['openFile'] });
    if (r.canceled || !r.filePaths[0]) return null;
    const p = r.filePaths[0];
    const buf = fs.readFileSync(p);
    if (buf.length > 1024 * 1024) throw new Error('文件过大，证书或私钥一般不超过 1MB');
    return { name: path.basename(p), text: buf.toString('utf8') };
  });
  ipcMain.handle('dlg:saveDir', async () => {
    const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });
  // ---- toolbox: file hashing (path from a file the user dropped / picked) and saving decoded bytes.
  ipcMain.handle('tools:hashFile', async (_e, filePath: string) => {
    const p = String(filePath);
    const st = fs.statSync(p);
    if (!st.isFile()) throw new Error('不是文件');
    const algs = ['md5', 'sha1', 'sha256'] as const;
    const hs = algs.map((a) => createHash(a));
    await new Promise<void>((res, rej) => fs.createReadStream(p).on('data', (d) => hs.forEach((x) => x.update(d))).on('end', () => res()).on('error', rej));
    return { name: path.basename(p), size: st.size, md5: hs[0].digest('hex'), sha1: hs[1].digest('hex'), sha256: hs[2].digest('hex') };
  });
  ipcMain.handle('tools:pickHashFile', async () => {
    const r = await dialog.showOpenDialog(win!, { title: '选择要计算哈希的文件', properties: ['openFile'] });
    return r.canceled ? null : r.filePaths[0] ?? null;
  });
  ipcMain.handle('tools:saveBytes', async (_e, name: string, bytes: Uint8Array) => {
    const r = await dialog.showSaveDialog(win!, { title: '保存解码出来的文件', defaultPath: String(name || 'decoded.bin') });
    if (r.canceled || !r.filePath) return null;
    fs.writeFileSync(r.filePath, Buffer.from(bytes));
    return r.filePath;
  });
  // ---- toolbox batch 2 (design/v29-tools2). iconv-lite and X509Certificate only exist on this side.
  const iconvEnc = (s: string, enc: Enc) => Uint8Array.from(iconv.encode(s, enc === 'utf-16le' ? 'utf16le' : enc));
  ipcMain.handle('tools:repair', (_e, text: string) => repairMojibake(String(text), iconvEnc));
  ipcMain.handle('tools:encode', (_e, text: string, enc: Enc) => iconvEnc(String(text), enc));
  ipcMain.handle('tools:parseCert', (_e, input: string | Uint8Array) => {
    try { return { ok: true, value: parseCertificates(input) }; } catch (e: any) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('tools:readFile', (_e, filePath: string, maxMb = 20) => {
    const p = String(filePath);
    const st = fs.statSync(p);
    if (!st.isFile()) throw new Error('不是文件');
    if (st.size > maxMb * 1048576) throw new Error(`文件太大（最多 ${maxMb} MB）`);
    return { name: path.basename(p), path: p, bytes: new Uint8Array(fs.readFileSync(p)) };
  });
  ipcMain.handle('tools:pickFile', async (_e, title: string, exts: string[]) => {
    const r = await dialog.showOpenDialog(win!, { title: String(title), properties: ['openFile'], filters: exts?.length ? [{ name: '文件', extensions: exts }, { name: '全部文件', extensions: ['*'] }] : [] });
    return r.canceled ? null : r.filePaths[0] ?? null;
  });
  ipcMain.handle('tools:saveText', async (_e, name: string, text: string, enc: Enc = 'utf-8', bom = false) => {
    const r = await dialog.showSaveDialog(win!, { title: '另存为', defaultPath: String(name || 'output.txt') });
    if (r.canceled || !r.filePath) return null;
    const body = iconvEnc(String(text), enc);
    fs.writeFileSync(r.filePath, bom && enc === 'utf-8' ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), body]) : body);
    return r.filePath;
  });
  // Markdown → PDF: render the (already sanitized) HTML in a hidden window with JS and network off.
  ipcMain.handle('tools:htmlToPdf', async (_e, name: string, html: string) => {
    const r = await dialog.showSaveDialog(win!, { title: '导出 PDF', defaultPath: String(name || 'document.pdf'), filters: [{ name: 'PDF', extensions: ['pdf'] }] });
    if (r.canceled || !r.filePath) return null;
    // Own in-memory session, so the network block below doesn't affect the main window.
    const w = new BrowserWindow({ show: false, webPreferences: { javascript: false, sandbox: true, offscreen: true, partition: `md-pdf-${Date.now()}` } });
    try {
      // No network: external images and fonts are blocked, the document is self-contained.
      w.webContents.session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (_d, cb) => cb({ cancel: true }));
      w.webContents.on('will-navigate', (ev) => ev.preventDefault());
      await w.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(String(html))}`);
      const pdf = await w.webContents.printToPDF({ pageSize: 'A4', printBackground: true, margins: { top: 0.6, bottom: 0.6, left: 0.6, right: 0.6 } });
      fs.writeFileSync(r.filePath, pdf);
      return r.filePath;
    } finally { w.destroy(); }
  });
  // Save target for a single rz/sz-style download.
  ipcMain.handle('dlg:saveFile', async (_e, name: string) => {
    const r = await dialog.showSaveDialog(win!, { defaultPath: name });
    return r.canceled ? null : r.filePath;
  });
  ipcMain.handle('os:showItem', (_e, p: string) => shell.showItemInFolder(p));
  // Auto-lock (设置 → 自动锁定): the renderer decides whether to act; main only reports the OS
  // lock and the system idle time. Both are fixed, argument-free signals.
  powerMonitor.on('lock-screen', () => win?.webContents.send('sys:lock'));
  ipcMain.handle('sys:idle', () => powerMonitor.getSystemIdleTime());
  // Custom background image: pick + copy into the data dir; the renderer only ever sees the stored name.
  const look = new Appearance(dataDir());
  ipcMain.handle('bg:pick', async (_e, slot?: unknown) => {
    const sl = isSlot(slot) ? slot : 'bg';
    const r = await dialog.showOpenDialog(win!, { title: sl === 'lk' ? '选择锁屏背景图' : '选择背景图', properties: ['openFile'], filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] }] });
    if (r.canceled || !r.filePaths[0]) return { ok: true, value: null };
    try { return { ok: true, value: look.importImage(r.filePaths[0], sl) }; } catch (e: any) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('bg:read', (_e, name: string) => {
    const f = look.read(String(name));
    return f ? `data:${f.mime};base64,${f.data.toString('base64')}` : null;
  });
  ipcMain.handle('bg:clear', (_e, slot?: unknown) => look.cleanup('', isSlot(slot) ? slot : 'bg'));

  // ---- updates (see updater.ts). The renderer can only trigger fixed actions; URLs come from config.
  updater = new Updater(dataDir(), (s) => win?.webContents.send('update:state', s), isPortable());
  // Test hook (same env var as the data dir): check right away and auto-download, so an end-to-end
  // install can be verified without clicking. Ignored in normal use.
  if (process.env.SHELLDECK_TEST_DATA_DIR && process.env.SHELLDECK_TEST_AUTOUPDATE === '1') {
    updater.check(true).then((s) => { if (s.phase === 'available') updater!.download(); }).catch(() => {});
  }
  const up = updater;
  const upInfo = () => ({ version: up.version, portable: up.portable, dataDir: dataDir(), migratedFrom, config: (({ deviceId, ...c }) => ({ ...c, deviceId: `${deviceId.slice(0, 8)}…` }))(up.config()), state: up.state, builtin: up.cfg.builtin() });
  ipcMain.handle('update:info', () => upInfo());
  ipcMain.handle('update:check', async () => { await up.check(true); return upInfo(); });
  ipcMain.handle('update:download', () => { up.download(); return true; });
  ipcMain.handle('update:cancel', () => { up.cancel(); return true; });
  ipcMain.handle('update:skip', (_e, v: string) => { up.skip(String(v)); return true; });
  ipcMain.handle('update:busy', () => api.busyState());
  ipcMain.handle('update:install', () => up.install());
  // Portable: swap the exe in place and relaunch. { ok:false, error } -> the UI shows the manual path.
  ipcMain.handle('update:restartPortable', () => {
    const r = up.restartPortable();
    if (r.ok) api?.closeAll();
    return r;
  });
  ipcMain.handle('update:showFile', () => { if (up.state.phase === 'downloaded' && up.state.file) shell.showItemInFolder(up.state.file); return true; });
  ipcMain.handle('update:prefs', (_e, p: { channel?: 'stable' | 'beta'; autoCheck?: boolean }) => {
    up.cfg.setPrefs({ channel: p.channel === 'beta' ? 'beta' : p.channel === 'stable' ? 'stable' : undefined, autoCheck: typeof p.autoCheck === 'boolean' ? p.autoCheck : undefined });
    return upInfo();
  });
  ipcMain.handle('update:probe', (_e, server: string) => up.probe(String(server)));
  // Save a server. `fingerprint` is what the user saw and confirmed in the probe; re-probe here so a
  // swapped server between "测试连接" and "保存" is caught.
  ipcMain.handle('update:setServer', async (_e, server: string, fingerprint: string) => {
    if (!String(server).trim()) { up.cfg.setServer('', []); return upInfo(); }
    const p = await up.probe(String(server));
    if (!p.ok) throw new Error(p.error ?? '连不上服务器');
    if (p.selfSigned && p.fingerprint !== String(fingerprint).toUpperCase()) throw new Error('证书和刚才确认的不一样，已拒绝保存，请重新测试连接');
    up.cfg.setServer(p.server, p.selfSigned ? [p.fingerprint] : []);
    return upInfo();
  });
  ipcMain.handle('update:resetServer', () => { up.cfg.resetServer(); return upInfo(); });
  up.start();

  // ---- teams (team.ts). Same server and pinned certificate as updates. Errors carry a code.
  const team = new TeamClient(api.store, up);
  const T = <A extends unknown[]>(f: (...a: A) => Promise<unknown> | unknown) => async (_e: unknown, ...a: A) => {
    try { return { ok: true, value: await f(...a) }; } catch (e: any) { return { ok: false, error: e.message, code: e.code }; }
  };
  ipcMain.handle('team:status', T(() => team.status()));
  ipcMain.handle('team:login', T((u: string, p: string, o?: { remember?: boolean; auto?: boolean }) => team.login(String(u), String(p ?? ''), o ? { remember: !!o.remember, auto: !!o.auto } : undefined)));
  ipcMain.handle('team:saved', T(() => team.saved()));
  ipcMain.handle('team:logout', T(() => team.logout()));
  // Management (teams, members, permissions) is in the admin web UI; the client only moves projects.
  ipcMain.handle('team:overview', T(() => team.overview()));
  ipcMain.handle('team:localState', T((pid: string) => team.localState(String(pid))));
  ipcMain.handle('team:share', T((pid: string, tid: string) => team.share(String(pid), String(tid))));
  ipcMain.handle('team:download', T((tid: string, tpid: string) => team.download(String(tid), String(tpid))));
  ipcMain.handle('team:preview', T((pid: string, res?: Record<string, 'mine' | 'theirs'>) => team.preview(String(pid), res)));
  ipcMain.handle('team:sync', T((pid: string, res: Record<string, 'mine' | 'theirs'>, prod: boolean) => team.sync(String(pid), res ?? {}, !!prod)));
  ipcMain.handle('team:detach', T((pid: string) => team.detach(String(pid))));

  // ---- 工具包 (pkgs.ts): download from the server with the team account, resume, verify SHA-256.
  const pkgs = new PackageClient(path.join(dataDir(), 'packages'), {
    server: () => { const s = up.config().server; if (!s) throw new Error('还没有配置服务器地址（设置 → 升级与服务器）'); return s; },
    token: () => (api.store.unlocked ? api.store.getSecret('passwords', 'account:token') : undefined),
    partition: up.apiPartition,
    deviceId: () => up.config().deviceId,
    trust: () => up.pinNow(),
  }, (id, st) => win?.webContents.send('pkg:event', id, st));
  ipcMain.handle('pkg:list', T(() => pkgs.list()));
  ipcMain.handle('pkg:download', T((id: string) => { pkgs.download(String(id)).catch(() => undefined); return true; }));
  ipcMain.handle('pkg:pause', T((id: string) => pkgs.pause(String(id))));
  ipcMain.handle('pkg:cancel', T((id: string) => pkgs.cancel(String(id))));
  ipcMain.handle('pkg:cleanOld', T(() => pkgs.cleanOld()));
  ipcMain.handle('pkg:openDir', T(() => shell.openPath(pkgs.dir)));
  ipcMain.handle('pkg:show', T((id: string) => shell.showItemInFolder(pkgs.local(String(id)).file)));
  // 安装: hand the file to Windows (UAC / SmartScreen apply as for a double-click). Only verified
  // files from the package folder, only on an explicit click.
  ipcMain.handle('pkg:open', T(async (id: string) => {
    const l = pkgs.local(String(id));
    if (!path.resolve(l.file).startsWith(path.resolve(pkgs.dir) + path.sep)) throw new Error('文件不在工具包目录里');
    const e = await shell.openPath(l.file);
    if (e) throw new Error(e);
    return true;
  }));
  // 传到服务器: upload through the normal SFTP path of an open-able SSH connection.
  ipcMain.handle('pkg:toServer', T((id: string, connId: string, dir: string, postCmd: string | null, pw?: string) =>
    api.pkgToServer(pkgs.local(String(id)), String(connId), String(dir), postCmd ? String(postCmd) : null, typeof pw === 'string' ? pw : undefined)));
  // Team-project exports ask the server first (permission + audit). Personal projects never do.
  api.exportCheck = (tid, tpid, n) => team.exportCheck(tid, tpid, n);
  // Consoles open arbitrary http(s) addresses; the URL is built in the main process from stored config,
  // never passed in from the renderer, and only http/https are allowed.
  api.openUrl = async (url) => {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('只能打开 http / https 地址');
    await shell.openExternal(u.toString());
  };
  // Only loopback http(s) URLs: this exists to open port-forwarded consoles.
  ipcMain.handle('os:openLocal', (_e, url: string) => {
    if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(url)) throw new Error('只能打开本机地址');
    return shell.openExternal(url);
  });

  createWindow();
});

app.on('window-all-closed', () => {
  api?.closeAll();
  app.quit();
});
