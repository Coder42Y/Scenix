import { app, BrowserWindow } from 'electron';
import { fileURLToPath } from 'node:url';

app.whenReady().then(async () => {
  const window = new BrowserWindow({
    width: 720,
    height: 560,
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  await window.loadFile(fileURLToPath(new URL('./index.html', import.meta.url)));
});
app.on('window-all-closed', () => app.quit());
