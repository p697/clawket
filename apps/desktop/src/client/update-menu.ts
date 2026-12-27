import { app, autoUpdater, dialog, Menu, MenuItem, type BrowserWindow } from 'electron';
import { updateFeed, updates, type UpdateStatus } from './updates';

declare const CLAWKET_MAC_UPDATE: boolean;

export function installUpdateMenu(win: BrowserWindow, busy: () => boolean, prepare: () => boolean, undo: () => void) {
  const feed = updateFeed(app.isPackaged, CLAWKET_MAC_UPDATE, process.platform, process.arch);
  if (!feed) return;
  const menu = Menu.getApplicationMenu();
  const application = menu?.items[0]?.submenu;
  if (!menu || !application) return;
  const zh = app.getLocale().startsWith('zh');
  const labels: Record<UpdateStatus, string> = zh
    ? { idle: '检查更新…', checking: '正在检查更新', downloading: '正在下载更新', ready: '重新启动并更新…', installing: '正在安装更新' }
    : { idle: 'Check for Updates…', checking: 'Checking for Updates', downloading: 'Downloading Update', ready: 'Restart and Update…', installing: 'Installing Update' };
  const item = new MenuItem({ label: labels.idle, click: () => controller.check(true) });
  application.insert(1, item);
  Menu.setApplicationMenu(menu);
  const controller = updates({
    check: () => {
      autoUpdater.setFeedURL({ url: feed, serverType: 'json' });
      autoUpdater.checkForUpdates();
    },
    changed: (status) => {
      item.label = labels[status];
      item.enabled = status === 'idle' || status === 'ready';
      Menu.setApplicationMenu(menu);
    },
    report: (result) => {
      const text = result === 'current'
        ? (zh ? 'Clawket 已是最新版本。' : 'Clawket is up to date.')
        : (zh ? '暂时无法更新，请稍后重试。' : 'Could not update Clawket. Try again later.');
      void dialog.showMessageBox({ message: text, buttons: [zh ? '好' : 'OK'] });
    },
    visible: () => win.isFocused() && !busy(),
    confirm: () => dialog.showMessageBoxSync({
      message: zh ? '新版本已下载。现在重新启动 Clawket？' : 'Update downloaded. Restart Clawket now?',
      buttons: zh ? ['重新启动并更新', '稍后'] : ['Restart and Update', 'Later'],
      defaultId: 1, cancelId: 1,
    }) === 0,
    install: () => {
      // Squirrel closes windows *before* before-quit. Let the app cancel while tasks are running.
      if (!prepare()) return false;
      try { autoUpdater.quitAndInstall(); } catch (error) { undo(); throw error; }
      return true;
    },
  });
  autoUpdater.on('error', () => { undo(); controller.fail(); });
  autoUpdater.on('update-available', controller.found);
  autoUpdater.on('update-downloaded', controller.downloaded);
  autoUpdater.on('update-not-available', controller.current);
  const first = setTimeout(() => controller.check(), 15_000);
  const every = setInterval(() => controller.check(), 4 * 60 * 60_000);
  app.once('will-quit', () => { clearTimeout(first); clearInterval(every); });
}
