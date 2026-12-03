const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('sd', {
  call: (method, ...args) => ipcRenderer.invoke(`api:${method}`, ...args),
  dlg: {
    openFiles: () => ipcRenderer.invoke('dlg:openFiles'),
    openText: () => ipcRenderer.invoke('dlg:openText'),
    saveDir: () => ipcRenderer.invoke('dlg:saveDir'),
    showItem: () => Promise.resolve(),
  },
  team: Object.fromEntries(["status","login","logout","overview","localState","share","download","preview","sync","detach"].map((m) => [m, (...a) => ipcRenderer.invoke('team:' + m, ...a)])),
  update: {
    info: () => ipcRenderer.invoke('update:info'),
    check: () => ipcRenderer.invoke('update:check'),
    download: () => ipcRenderer.invoke('update:download'),
    cancel: () => ipcRenderer.invoke('update:cancel'),
    skip: (v) => ipcRenderer.invoke('update:skip', v),
    busy: () => ipcRenderer.invoke('update:busy'),
    install: () => ipcRenderer.invoke('update:install'),
    showFile: () => ipcRenderer.invoke('update:showFile'),
    prefs: (p) => ipcRenderer.invoke('update:prefs', p),
    probe: (srv) => ipcRenderer.invoke('update:probe', srv),
    setServer: (srv, fp) => ipcRenderer.invoke('update:setServer', srv, fp),
    resetServer: () => ipcRenderer.invoke('update:resetServer'),
  },
  bg: {
    pick: () => ipcRenderer.invoke('bg:pick'),
    read: (name) => ipcRenderer.invoke('bg:read', name),
    clear: () => ipcRenderer.invoke('bg:clear'),
  },
  pathOf: (f) => { try { return webUtils.getPathForFile(f); } catch { return ''; } },
  on: (channel, fn) => {
    const h = (_e, ...args) => fn(...args);
    ipcRenderer.on(channel, h);
    return () => ipcRenderer.removeListener(channel, h);
  },
});
contextBridge.exposeInMainWorld('__shot', (name) => ipcRenderer.invoke('shot:take', name));
contextBridge.exposeInMainWorld('__diag', (s) => ipcRenderer.invoke('diag', s));
