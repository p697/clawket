import { webOrigin } from '../../mobile/src/web-access/channel';
import { diagnostic } from './diagnostics';
import { deviceVault } from './trusted';
import { safeStorage, app, BrowserWindow, dialog, session, shell, nativeTheme } from 'electron';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import monochrome from '../../mobile/src/theme/monochrome.json';
import { changesCatalog } from './live';
import { Reading } from './reading';
import { Chat } from './chat';
import { serve } from './server';
import { processHost } from './process-host';
import { butlerShell } from './butler-shell';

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
  let cat: ReturnType<typeof butlerShell> | undefined;
  const host = processHost(
    (_id, event) => {
      chat.live.observe(_id, event);
      const catalog = changesCatalog(event);
      if (catalog) chat.invalidate();
      else chat.changed();
      cat?.event(_id, event, catalog);
    },
    (id) => {
      chat.disconnected(id);
      cat?.forget(id);
    },
  );
  const reading = new Reading(join(app.getPath('userData'), 'bookmarks.json'));
  const chat: Chat = new Chat(host, {
    vault: deviceVault(join(app.getPath('userData'), 'paired-devices.bin'), safeStorage),
    reading,
    butler: (agents) => cat?.observe(agents),
    async pickDirectory() {
      const result = await dialog.showOpenDialog({ properties: ['openDirectory'] });
      return result.filePaths[0];
    },
    openOnline: () => shell.openExternal(webOrigin),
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
    backgroundColor: monochrome[nativeTheme.shouldUseDarkColors ? 'dark' : 'light'].canvasGrouped,
    webPreferences: {
      session: isolated,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webviewTag: false,
    },
  });
  diagnostic('window');
  win.webContents.on('render-process-gone', () => {
    chat.pairing.disconnected();
    diagnostic('render_failed');
  });
  win.webContents.on('did-start-loading', () => chat.pairing.disconnected());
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
  cat = butlerShell({
    dir: dirname(fileURLToPath(import.meta.url)),
    window: () => win,
    show,
    open(scope) {
      chat.focus(scope);
      show();
    },
    refresh: () => chat.survey(),
    notify: () => reading.notify,
    hideRuns: () => reading.inbox?.hideRuns ?? true,
    quit: () => app.quit(),
  });
  app.on('second-instance', show);
  app.on('activate', show);
  let quitting = false;
  win.on('close', (event) => {
    if (!quitting && process.platform === 'darwin') {
      event.preventDefault();
      win.hide();
    }
  });
  const discover = () => { void chat.discover().catch(() => {}); };
  discover();
  const discovery = setInterval(discover, 30000);
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', (e) => {
    if (quitting) return;
    quitting = true;
    e.preventDefault();
    clearInterval(discovery);
    reading.flush();
    cat?.close();
    cat = undefined;
    chat.pairing.disconnected();
    chat.web.disconnected();
    chat.trusted.close();
    chat.links.close();
    server.close();
    void Promise.resolve(host.close()).finally(() => app.quit());
  });
  await win.loadURL(server.origin + '/');
  diagnostic('ready');
}
