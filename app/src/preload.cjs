const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('scenix', {
  platform: process.platform,
  request: (id, input) => ipcRenderer.invoke('scenix:request', id, input),
  activate: id => ipcRenderer.invoke('scenix:activate', id),
  projects: () => ipcRenderer.invoke('scenix:projects'),
  newProject: () => ipcRenderer.invoke('scenix:project'),
  importCsv: (id, file) => ipcRenderer.invoke('scenix:request', id, { kind: 'import', path: webUtils.getPathForFile(file) }),
  refreshCsv: (id, artifactId, file) => ipcRenderer.invoke('scenix:request', id, {
    kind: 'refresh-canvas', artifactId, path: webUtils.getPathForFile(file),
  }),
  onEvent: callback => {
    const listener = (_event, event) => callback(event);
    ipcRenderer.on('scenix:event', listener);
    return () => ipcRenderer.removeListener('scenix:event', listener);
  },
});
