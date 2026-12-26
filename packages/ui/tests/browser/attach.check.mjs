import assert from 'node:assert/strict';
import { openPage, runCheck, taken, waitFor } from './page.mjs';

const key = 'claude-code:home';
const has = (page, selector) => page.run((name) => !!document.querySelector(name), selector);
const buttons = (page) => page.run(() => document.querySelectorAll('.composer .chosen button').length);
const set = async (page, kind) => {
  await page.load('phone-scripted', { kind: 'phone', language: 'zh-Hans', calm: true });
  await page.set({ kind });
  await page.tap(`.row[data-key$="${key}"]`);
  await waitFor(() => has(page, '.composer textarea'), 'composer');
};

async function desktop(page) {
  await set(page, 'desktop');
  await page.run(() => {
    window.commands = [];
    const { source } = window.scripted;
    const { ask } = source;
    source.ask = async (name, params) => {
      if (name === 'upload') {
        const { at, data, size } = params;
        window.commands.push({ name, at, size, n: atob(data).length });
        if (at === 0) await new Promise((resolve) => { window.resume = resolve; });
        return { have: at + atob(data).length };
      }
      if (name === 'send') {
        window.commands.push({ name, files: params.files });
        return { to: 'sent' };
      }
      return ask(name, params);
    };
    window.files = (how, n, size) => {
      const data = new DataTransfer();
      for (let i = 0; i < n; i++) data.items.add(new File([new Uint8Array(size)], 'menu.txt', { type: 'text/plain' }));
      const textarea = document.querySelector('.composer textarea');
      if (how === 'choose') {
        const input = document.querySelector('.composer input[type=file]');
        input.files = data.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      } else if (how === 'paste') textarea.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true }));
      else textarea.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true }));
    };
  });
  const at = (method, count, size = 12) => page.run((method, n, size) => window.files(method, n, size), method, count, size).then(page.settle);
  await at('choose', 1);
  await waitFor(async () => (await buttons(page)) === 1, 'file picker');
  await at('paste', 2);
  await waitFor(async () => (await buttons(page)) === 3, 'clipboard');
  await at('drop', 4);
  assert.equal(await buttons(page), 3);
  await at('drop', 3);
  await waitFor(async () => (await buttons(page)) === 6, 'drop');
  for (let i = 0; i < 6; i++) await page.tap('.composer .chosen button');
  await at('drop', 1, 1100000);
  await waitFor(async () => (await buttons(page)) === 1, 'large file');
  await page.tap('.composer .sendMessage');
  await waitFor(() => page.run(() => !!window.resume), 'first upload');
  await page.run(() => window.resume());
  await waitFor(() => page.run(() => window.commands.at(-1)?.name === 'send'), 'the complete message');
  const parts = await page.run(() => window.commands);
  const [sent] = parts.pop().files;
  assert.deepEqual(parts.map(({ at }) => at), [0, 261120, 522240, 783360, 1044480]);
  assert.equal(parts.reduce((sum, part) => sum + part.n, 0), 1100000);
  assert.ok(sent.upload && !sent.data);
  assert.deepEqual((await page.inspect()).problems, []);
  assert.deepEqual(taken(), { foreign: [], complaints: [] });
}

async function phone(page) {
  await set(page, 'phone');
  assert.equal(await has(page, '.attach'), false);
  await page.set({ can: { camera: true, library: true, files: true, paste: true } });
  await page.run(() => {
    const { host } = window.scripted;
    host.ask = async (message) => {
      host.heard.push(message);
      if (message.t === 'paste') return { text: 'Tea', pics: [] };
      return [{ id: message.from, mime: 'image/jpeg', name: 'A very long file name.jpg', size: 120000 }];
    };
  });
  for (const from of ['camera', 'library', 'files', 'paste']) {
    await page.tap('.attach');
    if (from === 'camera') await page.shoot('attach', true);
    await page.tap(`[data-pick-from=${from}]`);
  }
  assert.equal(await buttons(page), 3);
  assert.deepEqual((await page.inspect()).problems, []);
  assert.equal(await page.run(() => document.querySelector('.composer textarea').value), 'Tea');
  assert.deepEqual(await page.run(() => window.scripted.host.heard.filter(({ t }) => t === 'pick').map(({ max }) => max)), [6, 5, 4]);
  assert.deepEqual(taken(), { foreign: [], complaints: [] });
}

runCheck('attach', async () => {
  const page = await openPage({ width: 390, touch: true });
  await desktop(page);
  await phone(page);
  page.close();
  return 'files, paste, drop, per-message limits, phone choices and ordered uploads';
});
