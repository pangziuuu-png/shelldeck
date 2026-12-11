import { contextBridge, ipcRenderer, webUtils } from 'electron';

contextBridge.exposeInMainWorld('sd', {
  call: (method: string, ...args: unknown[]) => ipcRenderer.invoke(`api:${method}`, ...args),
  dlg: {
    openFiles: () => ipcRenderer.invoke('dlg:openFiles'),
    openText: () => ipcRenderer.invoke('dlg:openText'),
    saveDir: () => ipcRenderer.invoke('dlg:saveDir'),
    showItem: (p: string) => ipcRenderer.invoke('os:showItem', p),
    openLocal: (url: string) => ipcRenderer.invoke('os:openLocal', url),
  },
  tools: {
    hashFile: (p: string) => ipcRenderer.invoke('tools:hashFile', p),
    pickHashFile: () => ipcRenderer.invoke('tools:pickHashFile'),
    saveBytes: (name: string, bytes: Uint8Array) => ipcRenderer.invoke('tools:saveBytes', name, bytes),
    repair: (text: string) => ipcRenderer.invoke('tools:repair', text),
    encode: (text: string, enc: string) => ipcRenderer.invoke('tools:encode', text, enc),
    parseCert: (input: string | Uint8Array) => ipcRenderer.invoke('tools:parseCert', input),
    readFile: (p: string, maxMb?: number) => ipcRenderer.invoke('tools:readFile', p, maxMb),
    pickFile: (title: string, exts: string[]) => ipcRenderer.invoke('tools:pickFile', title, exts),
    saveText: (name: string, text: string, enc?: string, bom?: boolean) => ipcRenderer.invoke('tools:saveText', name, text, enc, bom),
    htmlToPdf: (name: string, html: string) => ipcRenderer.invoke('tools:htmlToPdf', name, html),
  },
  team: Object.fromEntries(['status', 'login', 'saved', 'logout', 'overview', 'localState', 'share', 'download', 'preview', 'sync', 'detach']
    .map((m) => [m, (...a: unknown[]) => ipcRenderer.invoke(`team:${m}`, ...a)])),
  // 工具包 (main/pkgs.ts): fixed channel names only.
  pkg: Object.fromEntries(['list', 'download', 'pause', 'cancel', 'cleanOld', 'openDir', 'show', 'open', 'toServer']
    .map((m) => [m, (...a: unknown[]) => ipcRenderer.invoke(`pkg:${m}`, ...a)])),
  update: {
    info: () => ipcRenderer.invoke('update:info'),
    check: () => ipcRenderer.invoke('update:check'),
    download: () => ipcRenderer.invoke('update:download'),
    cancel: () => ipcRenderer.invoke('update:cancel'),
    skip: (v: string) => ipcRenderer.invoke('update:skip', v),
    busy: () => ipcRenderer.invoke('update:busy'),
    install: () => ipcRenderer.invoke('update:install'),
    restartPortable: () => ipcRenderer.invoke('update:restartPortable'),
    showFile: () => ipcRenderer.invoke('update:showFile'),
    prefs: (p: { channel?: string; autoCheck?: boolean }) => ipcRenderer.invoke('update:prefs', p),
    probe: (server: string) => ipcRenderer.invoke('update:probe', server),
    setServer: (server: string, fingerprint: string) => ipcRenderer.invoke('update:setServer', server, fingerprint),
    resetServer: () => ipcRenderer.invoke('update:resetServer'),
  },
  bg: {
    pick: (slot?: 'bg' | 'lk') => ipcRenderer.invoke('bg:pick', slot),
    read: (name: string) => ipcRenderer.invoke('bg:read', name),
    clear: (slot?: 'bg' | 'lk') => ipcRenderer.invoke('bg:clear', slot),
  },
  /** Seconds since the last keyboard / mouse input anywhere on the system (auto-lock). */
  idleSeconds: () => ipcRenderer.invoke('sys:idle') as Promise<number>,
  /** Absolute path of a dropped File (Electron >= 32 removed File.path). */
  pathOf: (f: File) => webUtils.getPathForFile(f),
  on: (channel: string, fn: (...args: unknown[]) => void) => {
    const allowed = ['shell:data', 'session:closed', 'transfer:progress', 'zm:event', 'edit:event', 'lan:event', 'update:state', 'sys:lock', 'pkg:event'];
    if (!allowed.includes(channel)) throw new Error(`channel not allowed: ${channel}`);
    const h = (_e: unknown, ...args: unknown[]) => fn(...args);
    ipcRenderer.on(channel, h);
    return () => ipcRenderer.removeListener(channel, h);
  },
});
