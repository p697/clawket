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

  let attached = false;
  const example: Client = {
    info: { api: 1, by: 'desktop', nonce: 'private-owner-token', version: '4' },
    async ask() { throw new Error('no commands'); }, async bytes() { throw new Error('no files'); },
    view() {}, front() {}, close() {},
    on(listener) {
      attached = true;
      listener({ t: 'up', way: 'here' });
      listener({
        t: 'hello', asOf: 1, items: [], me: { owner: true, write: true, id: 'here' },
        host: { name: 'Example', version: '4', ready: true, onboarded: true, since: 0, agents: [], can: {}, devices: [] },
      });
      return () => {};
    },
  };
  try {
    const win = await createClientWindow({
      dir: fileURLToPath(new URL('.', import.meta.url)), show: false, attach: async () => example, vault: new Vault('unused'),
    });
    for (let retry = 0; retry < 100 && !attached; retry++) await wait(100);
    if (!attached) throw new Error('Did not reach the local source');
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
    win.destroy();
    console.log('Client page ready. Sandbox, preload and local source verified.');
    app.exit(0);
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Client failed');
    app.exit(1);
  }
}
