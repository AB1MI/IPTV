const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('livefyDesktop', {
  platform: process.platform,
  arch: process.arch,
  isDesktop: true
});

contextBridge.exposeInMainWorld('livefyUpdater', {
  getVersion: () => ipcRenderer.invoke('updater:getVersion'),
  checkForUpdates: (manual = true) => ipcRenderer.invoke('updater:check', manual),
  installUpdate: () => ipcRenderer.invoke('updater:install'),
  onStatus: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('updater:status', listener);
    return () => ipcRenderer.removeListener('updater:status', listener);
  }
});
