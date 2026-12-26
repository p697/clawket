// Product entry, not the page that starts with scripted sources. Only the native host is a stand-in.
import assert from 'node:assert/strict';
import { chosen, has, keysOf, tab } from './steps.mjs';
import { openPage, runCheck, taken, waitFor } from './page.mjs';

runCheck('phone', async () => {
  const page = await openPage({ width: 390, touch: true });
  await page.before(() => {
    window.heard = [];
    window.tell = (message) => window.__clawket(JSON.stringify({ v: 1, run: 'one', ...message }));
    window.ReactNativeWebView = {
      postMessage(json) {
        const m = JSON.parse(json);
        window.heard.push(m);
        if (m.t === 'hello') window.tell({
          t: 'boot', kind: 'phone', form: 'phone', os: 'android', online: true,
          look: { scheme: 'light', textScale: 1, chatFont: 1, reduceMotion: true },
          insets: { left: 0, right: 0, top: 44, bottom: 24, keyboard: 0 },
          can: { classic: true, pages: ['connections', 'account'] }, language: 'zh-Hans', rtl: false,
          prefs: {}, links: [], sources: [], access: { full: true, canAdd: true, rules: [] },
        });
      },
    };
  });
  await page.load('phone');
  const messages = (t) => page.run((name) => window.heard.filter((m) => m.t === name), t);
  assert.equal((await messages('hello'))[0].run, '');
  await waitFor(async () => (await messages('painted')).length > 0, 'a frame of the installed page');
  assert.equal((await messages('painted'))[0].run, 'one');
  await page.run(() => {
    window.tell({ t: 'sources', sources: [{ kind: 'connection', id: 'saved' }] });
    window.tell({ t: 'sources', sources: [{ kind: 'connection', id: 'saved' }] });
  });
  await page.settle();
  assert.deepEqual((await messages('start')).map((m) => m.on), [true]);
  // Old phone accounts can say hello from disk without ever coming up.
  await page.run(() => {
    const seat = {
      id: 'codex', name: 'Codex', state: 'offline', note: '', place: 'none', may: [], models: 'none',
      takes: { images: false, files: false },
    };
    const host = {
      name: '代码助手', version: '3.2.1', since: 0, onboarded: true, ready: true, agents: [seat], can: {}, devices: [],
    };
    const item = {
      key: 'codex:search', agent: 'codex', title: '修复搜索', place: { kind: 'none' }, at: Date.now() - 86400000,
      pinned: false, unread: false, state: 'idle', line: '', mine: false, may: [],
    };
    const me = { id: 'saved', owner: true, write: true };
    window.account = (event) => window.tell({ t: 'source', source: 'saved', event });
    window.account({ t: 'hello', host, me, items: [item], asOf: Date.now() });
    window.account({ t: 'down', why: 'paused' });
  });
  await waitFor(async () => (await chosen(page)) === 'all', 'paused account opens its saved list');
  assert.deepEqual(await keysOf(page), ['saved/codex:search']);
  assert.equal(await page.run(() => document.querySelector('h1').textContent), '已暂停', 'the first saved frame tells why');
  assert.ok(await has(page, '.list .offline'));
  assert.equal((await messages('source')).some((m) => m.name === 'conv'), false);
  await page.tap(tab('mine'));
  assert.ok(await has(page, '.empty .pill'));
  await page.tap('.empty .pill');
  assert.deepEqual(await keysOf(page), ['saved/codex:search']);
  await page.tap(tab('working'));
  await page.run(() => window.account({ t: 'up', way: 'here' }));
  await page.settle();
  assert.equal(await chosen(page), 'working', 'a reconnect keeps a manual choice');
  await page.tap(tab('all'));
  await page.tap('.home header button[aria-label="电脑和账号"]');
  await page.shoot('phone-settings');
  await page.tap('.menu button:first-of-type');
  assert.equal((await messages('page'))[0].page.name, 'connections');
  await page.tap('.home header button[aria-label="电脑和账号"]');
  await page.tap('.menu button:last-of-type');
  await page.shoot('phone-classic');
  assert.equal((await messages('classic')).length, 0);
  await page.run(() => window.tell({ t: 'back' }));
  await page.settle();
  assert.equal(await page.run(() => !!document.querySelector('.sheetBody')), false);
  await page.tap('.home header button[aria-label="电脑和账号"]');
  await page.tap('.menu button:last-of-type');
  await page.tap('.sheetBody .wideBtn');
  assert.equal((await messages('classic')).length, 1);
  await page.run(() => window.tell({ t: 'sources', sources: [] }));
  assert.deepEqual((await messages('start')).map((m) => m.on), [true, false]);
  assert.deepEqual(taken(), { foreign: [], complaints: [] });
  page.close();
  return 'installed bundle starts, adds and removes a saved connection once, opens native pages and confirms the switch back';
});
