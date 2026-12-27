import { fork } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { app, protocol } from 'electron';
import type { Client } from '@clawket/engine/client';
import { createClientWindow } from '../src/client/window';
import { Vault } from '../src/client/vault';

protocol.registerSchemesAsPrivileged([{ scheme: 'clawket-app', privileges: { secure: true, standard: true, supportFetchAPI: true, stream: true } }]);
app.dock?.hide();
void run().catch(error => {
  console.error(error instanceof Error ? error.message : 'Desktop test failed');
  app.exit(1);
});

async function run() {
  await app.whenReady();

  let attachments = 0;
  let listeners = 0;
  const example: Client = {
    info: { api: 1, by: 'desktop', nonce: 'private-owner-token', version: '4' },
    async ask() { throw new Error('no commands'); }, async bytes() { throw new Error('no files'); },
    view() {}, front() {}, close() {},
    on(listener) {
      attachments++;
      listeners++;
      listener({ t: 'up', way: 'here' });
      listener({
        t: 'hello', asOf: 1, items: [], me: { owner: true, write: true, id: 'here' },
        host: { name: 'Example', version: '4', ready: true, onboarded: true, since: 0, agents: [], can: {}, devices: [] },
      });
      return () => { listeners--; };
    },
  };
  try {
    const win = await createClientWindow({
      dir: fileURLToPath(new URL('.', import.meta.url)), show: false, attach: async () => example, vault: new Vault('unused'),
    });
    for (let retry = 0; retry < 100 && !attachments; retry++) await wait(100);
    if (!attachments) throw new Error('Did not reach the local source');
    win.webContents.reload();
    for (let retry = 0; retry < 100 && attachments < 2; retry++) await wait(80);
    if (attachments !== 2 || listeners !== 1) throw new Error('Reload did not renew the local subscription');
    await wait(200);
    const result = await win.webContents.executeJavaScript(`({
      origin: location.protocol + '//' + location.host,
      methods: Object.keys(window.clawketHost).sort().join(','),
      isolated: typeof require === 'undefined' && typeof process === 'undefined',
      drawn: document.body.innerText.trim().length > 0,
      leaked: document.documentElement.outerHTML.includes('private-owner-token'),
    })`);
    if (result.origin !== 'clawket-app://ui' || result.methods !== 'listen,postMessage' || !result.drawn || !result.isolated || result.leaked) {
      throw new Error('Invalid page ' + JSON.stringify(result));
    }
    if (app.isPackaged && process.env.CLAWKET_SMOKE_RESULT) {
      await checkEngine();
      writeFileSync(process.env.CLAWKET_SMOKE_RESULT, 'ok', { flag: 'wx' });
    }
    win.destroy();
    console.log('Client page ready. Sandbox, preload and local source verified.');
    app.exit(0);
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Client failed');
    app.exit(1);
  }
}

// This test-only bundle starts the packaged child with no Agent discovery, shell lookup or external service.
async function checkEngine() {
  const home = process.env.CLAWKET_ENGINE_HOME;
  if (!home) throw new Error('Missing isolated engine home');
  const child = fork(new URL('./engine.mjs', import.meta.url), ['4'], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  await new Promise<void>((resolve, reject) => {
    let ready = false;
    const timeout = () => {
      const stage = ready ? 'shutdown' : 'startup';
      const files = ['.', 'owner.lock', 'endpoint.json'].filter(file => existsSync(join(home, file)));
      child.kill();
      reject(new Error('Engine ' + stage + ' timeout, present: ' + files.join(', ')));
    };
    let timer = setTimeout(timeout, 15_000);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('message', message => {
      ready = message === 'owner';
      clearTimeout(timer);
      timer = setTimeout(timeout, 15_000);
      child.disconnect();
    });
    child.once('exit', code => {
      clearTimeout(timer);
      if (ready && code === 0 && !existsSync(join(home, 'owner.lock')) && !existsSync(join(home, 'endpoint.json'))) resolve();
      else reject(new Error('Packaged engine failed'));
    });
  });
}
