import assert from 'node:assert/strict';
import { openPage, runCheck, speak, taken, waitFor } from './page.mjs';

const has = (page, selector) => page.run((name) => !!document.querySelector(name), selector);
const read = (page) => page.run(() => window.requested);
const clear = async (page) => {
  assert.deepEqual((await page.inspect()).problems, []);
  assert.deepEqual(taken(), { foreign: [], complaints: [] });
};

async function start(page) {
  await page.load('phone-scripted', { kind: 'phone', language: 'zh-Hans', calm: true, can: { save: true } });
  await page.run(() => {
    const { source, host } = window.scripted;
    window.requested = [];
    window.written = [];
    window.revoked = [];
    const { bytes } = source;
    const { ask } = host;
    const revoke = URL.revokeObjectURL;
    URL.revokeObjectURL = (url) => {
      window.revoked.push(url);
      revoke(url);
    };
    source.bytes = async (ref, part) => {
      window.requested.push([ref, part]);
      if (ref === 'note') return {
        data: new TextEncoder().encode('<img src=x onerror="alert(1)">\n\nMenu'),
        mime: 'text/html',
      };
      return bytes(ref, part);
    };
    host.ask = async (message) => {
      if (message.t !== 'file') return ask(message);
      window.written.push(message);
      return true;
    };
    const off = source.on((event) => {
      if (event.t === 'up') queueMicrotask(() => source.tell({ t: 'up', way: 'far' }));
      if (event.t !== 'hello') return;
      off();
      const host = event.host;
      queueMicrotask(() => source.tell({ t: 'host', host: { ...host, can: { ...host.can, files: true } } }));
    });
    source.start();
  });
  await page.settle();
  await page.tap('.row[data-key$="claude-code:home"]');
  await waitFor(() => has(page, '.turn'), 'opening the conversation');
  await page.run(() => {
    const { source } = window.scripted;
    const key = 'claude-code:home';
    const files = [
      { name: 'Menu.png', ref: 'pic/cafe', image: true, small: true },
      { name: 'Cover.png', ref: 'pic/bird', image: true, small: true },
      { name: 'Plan.txt', image: false, ref: 'missing', gone: 'gone' },
      { name: 'Notes.csv', image: false, ref: 'blocked', gone: 'blocked' },
      { name: 'Map.pdf', image: false, ref: 'large', size: 160000000 },
      { name: 'Poster.png', image: true, ref: 'poster', size: 12000000 },
    ];
    const links = { '/example/menu.txt': { image: false, kind: 'text', ref: 'note', name: 'Text.txt' } };
    const prs = [{ id: 'example/menu#1', title: 'Update the menu', url: 'https://github.com/example/menu/pull/1', state: 'merged' }];
    const turns = [{ id: 'a', reply: [{ id: 'b', text: '[Menu](/example/menu.txt)', files, links, prs }] }];
    source.tell({ t: 'conv', conv: { ...source.read(key), turns, asOf: Date.now() } });
  });
  await waitFor(() => has(page, '.pictureTile img'), 'thumbnail');
  await page.settle();
}

runCheck('files', async () => {
  const page = await openPage({ width: 390, touch: true });
  await start(page);
  assert.equal(await page.run(() => document.querySelectorAll('.documentTile:disabled').length), 3);
  const calls = await read(page);
  assert.deepEqual(calls.filter(([ref]) => ['blocked', 'missing', 'large', 'poster'].includes(ref)), []);
  assert.ok(calls.some(([ref, part]) => ref === 'pic/cafe' && part === 'small'));
  assert.equal(calls.some(([ref, part]) => ref === 'pic/cafe' && !part), false);
  await clear(page);
  await page.shoot('files', true);
  await page.tap('.pictureTile');
  await waitFor(() => has(page, '.sharp img'), 'large image');
  assert.ok((await read(page)).some(([ref, part]) => ref === 'pic/cafe' && !part));
  await speak(page, 'ar');
  await page.set({ scheme: 'dark' });
  await page.tap('.flip button:last-child');
  await waitFor(() => page.run(() => window.revoked.length >= 1), 'release the previous full image');
  await waitFor(() => has(page, '.sharp img[alt="Cover.png"]'), 'second image');
  await clear(page);
  await page.shoot('gallery-ar', true);
  await page.tap('.fileActions button:last-child');
  const [saved] = await page.run(() => window.written);
  assert.deepEqual([saved.name, saved.at, saved.more], ['Cover.png', 0, false]);
  await page.keys('Escape');
  await page.tap('.words .address');
  await waitFor(() => has(page, '.fileReader pre'), 'plain text');
  assert.equal(await has(page, '.fileReader pre img'), false);
  assert.match(await page.run(() => document.querySelector('.fileReader pre').textContent), /<img/);
  await clear(page);
  await page.keys('Escape');
  await page.tap('[data-back]');
  await waitFor(() => page.run(() => window.revoked.length >= 5), 'release object URLs');
  assert.deepEqual(taken(), { foreign: [], complaints: [] });
  page.close();
  return 'thumbnails, gallery, RTL, blocked and missing files, range limits, HTML as text and release';
});
