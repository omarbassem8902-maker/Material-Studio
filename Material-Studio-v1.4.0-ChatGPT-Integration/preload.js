const { contextBridge, ipcRenderer } = require('electron');

const api = Object.freeze({
  initialStorage: ipcRenderer.sendSync('material-studio:load') || {},
  saveStorage(storage) {
    ipcRenderer.send('material-studio:save', storage && typeof storage === 'object' ? storage : {});
    return true;
  },
  backupNow(storage) {
    return ipcRenderer.invoke('material-studio:backup-now', storage && typeof storage === 'object' ? storage : {});
  },
  openBackups() { return ipcRenderer.invoke('material-studio:open-backups'); },
  openDataFolder() { return ipcRenderer.invoke('material-studio:open-data'); },
  restoreBackup() { return ipcRenderer.invoke('material-studio:restore-backup'); },
  saveAs(storage) { return ipcRenderer.invoke('material-studio:save-as', storage && typeof storage === 'object' ? storage : {}); },
  saveProject(storage) { return ipcRenderer.invoke('material-studio:save-project', storage && typeof storage === 'object' ? storage : {}); },
  exportPdf(html) { return ipcRenderer.invoke('material-studio:export-pdf', typeof html === 'string' ? html : ''); },
  cloudRead() { return ipcRenderer.invoke('material-studio:cloud-read'); },
  cloudWrite(value) { return ipcRenderer.invoke('material-studio:cloud-write', value && typeof value === 'object' ? value : {}); },
  chatgptStatus() { return ipcRenderer.invoke('material-studio:chatgpt-status'); },
  chatgptSignIn() { return ipcRenderer.invoke('material-studio:chatgpt-sign-in'); },
  chatgptSignOut() { return ipcRenderer.invoke('material-studio:chatgpt-sign-out'); },
  chatgptOpenUsage() { return ipcRenderer.invoke('material-studio:chatgpt-open-usage'); },
  aiKeyStatus() { return ipcRenderer.invoke('material-studio:ai-key-status'); },
  aiSaveKey(key) { return ipcRenderer.invoke('material-studio:ai-save-key', typeof key === 'string' ? key : ''); },
  aiClearKey() { return ipcRenderer.invoke('material-studio:ai-clear-key'); },
  aiChat(payload) { return ipcRenderer.invoke('material-studio:ai-chat', payload && typeof payload === 'object' ? payload : {}); },
  onAiProgress(callback) { if (typeof callback !== 'function') return () => {}; const listener = (_event, data) => callback(data); ipcRenderer.on('material-studio:ai-progress', listener); return () => ipcRenderer.removeListener('material-studio:ai-progress', listener); },
  aiEditImage(payload) { return ipcRenderer.invoke('material-studio:ai-edit-image', payload && typeof payload === 'object' ? payload : {}); }
});

contextBridge.exposeInMainWorld('materialStudio', api);
