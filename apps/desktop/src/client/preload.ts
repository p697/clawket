import { contextBridge, ipcRenderer } from 'electron';

// No channel name, Electron event, token or local filesystem object crosses this boundary.
if (process.isMainFrame) contextBridge.exposeInMainWorld('clawketHost', {
  postMessage: (text: string) => {
    if (typeof text === 'string' && text.length <= 512 * 1024) ipcRenderer.send('client:up', text);
  },
  listen: (hear: (text: string) => void) => {
    ipcRenderer.removeAllListeners('client:down');
    ipcRenderer.on('client:down', (_event, text) => { if (typeof text === 'string') hear(text); });
  },
});
