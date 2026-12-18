const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('scenix', {
  platform: process.platform,
  request: (id, input) => ipcRenderer.invoke('scenix:request', id, input),
  activate: id => ipcRenderer.invoke('scenix:activate', id),
  projects: () => ipcRenderer.invoke('scenix:projects'),
  discoverRuntimes: () => ipcRenderer.invoke('scenix:runtime-discovery'),
  onboardingStatus: () => ipcRenderer.invoke('scenix:onboarding', 'status'),
  onboardingCatalog: () => ipcRenderer.invoke('scenix:onboarding', 'catalog'),
  authenticate: input => ipcRenderer.invoke('scenix:onboarding', 'authenticate', input),
  cancelAuthentication: () => ipcRenderer.invoke('scenix:onboarding', 'cancel'),
  finishOnboarding: choices => ipcRenderer.invoke('scenix:onboarding', 'finish', choices),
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
