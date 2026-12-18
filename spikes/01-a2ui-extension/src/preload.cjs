const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, onValue) {
  const listener = (_event, value) => onValue(value);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('scenix', {
  run: input => ipcRenderer.invoke('scenix:run', input),
  onSurface: onValue => subscribe('scenix:surface', onValue),
  onText: onValue => subscribe('scenix:text', onValue),
});
