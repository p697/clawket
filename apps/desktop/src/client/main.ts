import { fork, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, dialog, protocol, safeStorage } from 'electron';
import { attachOrStart, engineMode, VERSION } from '@clawket/engine/client';
import { Vault } from './vault';
import { createClientWindow } from './window';

app.setName('Clawket');
protocol.registerSchemesAsPrivileged([{
  scheme: 'clawket-app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
}]);

async function boot() {
  await app.whenReady();
  let child: ChildProcess | undefined;
  let busy = false;
  let quitting = false;
  const start = () => {
    if (child) return;
    const next = fork(new URL('./engine.mjs', import.meta.url), [app.getVersion()], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    child = next;
    const clear = () => { if (child === next) child = undefined; };
    next.once('exit', clear);
    next.once('error', clear);
  };

  const win = await createClientWindow({
    dir: fileURLToPath(new URL('.', import.meta.url)),
    vault: new Vault(join(app.getPath('userData'), 'client.vault'), safeStorage),
    attach: async () => {
      if (engineMode() === 'off') throw new Error('Engine disabled');
      return attachOrStart({ version: VERSION, start });
    },
    activity: value => { busy = value; },
  });
  const show = () => { if (win.isMinimized()) win.restore(); win.show(); win.focus(); };
  app.on('activate', show);
  app.on('second-instance', show);
  win.on('close', event => {
    if (!quitting && process.platform === 'darwin') { event.preventDefault(); win.hide(); }
  });
  app.on('before-quit', event => {
    if (quitting) return;
    if (busy && child?.connected) {
      const chinese = app.getLocale().startsWith('zh');
      const choice = dialog.showMessageBoxSync(win, {
        message: chinese ? '仍有任务在运行。退出会中断这些任务。' : 'Quitting will interrupt running tasks.',
        buttons: chinese ? ['继续运行', '停止并退出'] : ['Keep running', 'Stop and quit'],
        defaultId: 0, cancelId: 0,
      });
      if (choice === 0) { event.preventDefault(); win.hide(); return; }
    }
    quitting = true;
    if (child?.connected) child.disconnect();
  });
  app.on('window-all-closed', () => app.quit());
}

if (!app.requestSingleInstanceLock()) app.quit();
else void boot().catch(() => {
  dialog.showErrorBox('Clawket', 'Could not open the Clawket window.');
  app.quit();
});
