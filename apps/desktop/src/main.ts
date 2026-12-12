import { diagnostic } from './diagnostics';
import { app, BrowserWindow, dialog, session, shell } from 'electron';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { object } from './conversations';
import { Chat } from './chat';
import { serve } from './server';
import { processHost } from './process-host';

app.setName('Clawket');
if (!app.requestSingleInstanceLock()) app.quit();
else
  void boot().catch(() => {
    diagnostic('boot_failed');
    dialog.showErrorBox('Clawket', '无法启动本机服务，请检查端口或重新打开应用。');
    app.quit();
  });

async function boot() {
  await app.whenReady();
  app.dock?.setIcon(join(dirname(fileURLToPath(import.meta.url)), 'icon.png'));
  if (process.platform === 'darwin') {
    process.env.PATH = [
      process.env.PATH,
      '/opt/homebrew/bin',
      '/usr/local/bin',
      join(homedir(), '.local/bin'),
      join(homedir(), '.npm-global/bin'),
    ].join(':');
  }
  const host = processHost((_id, event) => {
    chat.live.observe(_id, event);
    const kind = object(object(event).payload).type;
    if (
      kind === 'session_info_update' ||
      kind === 'run_finished' ||
      kind === 'question_requested' ||
      kind === 'question_resolved'
    )
      chat.invalidate();
    else chat.changed();
  });
  const chat: Chat = new Chat(host, {
    async pickDirectory() {
      const result = await dialog.showOpenDialog({ properties: ['openDirectory'] });
      return result.filePaths[0];
    },
    openBrowser() {
      void shell.openExternal(server.origin);
    },
  });
  const server = await serve(
    chat,
    join(dirname(fileURLToPath(import.meta.url)), 'public'),
    Number(process.env.CLAWKET_DESKTOP_PORT || 0),
    process.env.CLAWKET_WEB_ORIGIN,
  );
  const isolated = session.fromPartition('clawket');
  isolated.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  isolated.setPermissionCheckHandler(() => false);
  const win = new BrowserWindow({
    title: 'Clawket',
    width: 1210,
    height: 836,
    minWidth: 780,
    minHeight: 580,
    backgroundColor: '#f4f6fa',
    webPreferences: {
      session: isolated,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webviewTag: false,
    },
  });
  diagnostic('window');
  win.webContents.on('render-process-gone', () => diagnostic('render_failed'));
  isolated.webRequest.onBeforeSendHeaders((details, cb) => {
    if (
      details.webContentsId === win.webContents.id &&
      details.url === server.origin + '/api' &&
      details.method === 'POST' &&
      (details.requestHeaders.Origin || details.requestHeaders.origin) === server.origin
    ) {
      details.requestHeaders.Authorization = 'Bearer ' + chat.access.owner;
    }
    cb({ requestHeaders: details.requestHeaders });
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  const show = () => {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  };
  app.on('second-instance', show);
  app.on('activate', show);
  let quitting = false;
  win.on('close', (event) => {
    if (!quitting && process.platform === 'darwin') {
      event.preventDefault();
      win.hide();
    }
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', (e) => {
    if (quitting) return;
    quitting = true;
    e.preventDefault();
    chat.links.close();
    server.close();
    void Promise.resolve(host.close()).finally(() => app.quit());
  });
  await win.loadURL(server.origin + '/');
  diagnostic('ready');
}
