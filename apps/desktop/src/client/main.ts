import { fork } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, dialog, protocol, safeStorage } from 'electron';
import { attachOrStart, engineMode, VERSION } from '@clawket/engine/client';
import { engineProcess } from './engine-process';
import { installUpdateMenu } from './update-menu';
import { Vault } from './vault';
import { createClientWindow } from './window';

app.setName('Clawket');
protocol.registerSchemesAsPrivileged([{
  scheme: 'clawket-app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
}]);

async function boot() {
  await app.whenReady();
  let busy = false;
  let quitting = false;
  const engine = engineProcess(() => fork(new URL('./engine.mjs', import.meta.url), [app.getVersion()], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  }), () => !quitting && engineMode() !== 'off');

  const win = await createClientWindow({
    dir: fileURLToPath(new URL('.', import.meta.url)),
    vault: new Vault(join(app.getPath('userData'), 'client.vault'), safeStorage),
    attach: async () => {
      if (engineMode() === 'off') throw new Error('Engine disabled');
      return attachOrStart({ version: VERSION, start: engine.start });
    },
    activity: value => { busy = value; },
  });
  const show = () => { if (win.isMinimized()) win.restore(); win.show(); win.focus(); };
  app.on('activate', show);
  app.on('second-instance', show);
  const prepare = () => {
    if (quitting) return true;
    if (busy && engine.connected()) {
      const chinese = app.getLocale().startsWith('zh');
      const choice = dialog.showMessageBoxSync(win, {
        message: chinese ? '仍有任务在运行。退出会中断这些任务。' : 'Quitting will interrupt running tasks.',
        buttons: chinese ? ['继续运行', '停止并退出'] : ['Keep running', 'Stop and quit'],
        defaultId: 0, cancelId: 0,
      });
      if (choice === 0) return false;
    }
    quitting = true;
    return true;
  };
  win.on('close', event => {
    if (quitting) return;
    if (process.platform === 'darwin') {
      event.preventDefault();
      win.hide();
    } else if (!prepare()) {
      // The user can still keep working. window-all-closed would be too late.
      event.preventDefault();
    }
  });
  installUpdateMenu(win, () => busy, prepare, () => { quitting = false; });
  app.on('before-quit', event => {
    if (!prepare()) event.preventDefault();
  });
  app.on('will-quit', () => {
    engine.close();
  });
  app.on('window-all-closed', () => app.quit());
}

if (!app.requestSingleInstanceLock()) app.quit();
else void boot().catch(() => {
  dialog.showErrorBox('Clawket', 'Could not open the Clawket window.');
  app.quit();
});
