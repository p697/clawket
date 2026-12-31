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
          t: 'boot', kind: 'phone', form: 'phone', os: location.hash.includes('ios') ? 'ios' : 'android', online: true,
          look: { scheme: 'light', textScale: 1, chatFont: 1, reduceMotion: true },
          insets: { left: 0, right: 0, top: 44, bottom: 24, keyboard: 0 },
          can: { scan: true, pages: ['connections', 'account'] }, language: 'zh-Hans', rtl: false,
          prefs: {}, links: [], sources: [], access: { loading: true, full: false, canAdd: false, rules: [] },
        });
      },
    };
  });
  await page.load('phone');
  const messages = (t) => page.run((name) => window.heard.filter((m) => m.t === name), t);
  assert.equal((await messages('hello'))[0].run, '');
  assert.equal(await page.run(() => document.querySelector('.list .empty p').textContent), '正在读电脑上的对话');
  await waitFor(async () => (await messages('painted')).length > 0, 'a slow registry cannot trip native recovery');
  assert.equal((await messages('painted'))[0].run, 'one');
  assert.equal(await has(page, '.computers'), false, 'nobody is asked for a computer before the accounts are read');
  await page.run(() => window.tell({ t: 'can', can: { pages: ['connections', 'account'] } }));
  await page.run(() => {
    const sources = ['saved', 'slow1', 'slow2'].map((id) => ({ kind: 'connection', id }));
    window.tell({ t: 'sources', sources });
    window.tell({ t: 'sources', sources });
  });
  await page.settle();
  assert.deepEqual((await messages('start')).map((m) => m.on), [true, true, true]);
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
      pinned: false, unread: false, state: 'idle', line: '保存的摘要', mine: false, may: [],
    };
    const me = { id: 'saved', owner: true, write: true };
    window.account = (event) => window.tell({ t: 'source', source: 'saved', event });
    window.account({ t: 'hello', host, me, items: [item], asOf: Date.now() });
  });
  await waitFor(async () => (await chosen(page)) === 'all', 'paused account opens its saved list');
  assert.deepEqual(await keysOf(page), ['saved/codex:search']);
  assert.equal(await has(page, '.row .l2'), false, 'a title can paint before its preview is authorized');
  await page.run(() => {
    window.account({ t: 'down', why: 'paused' });
  });
  await page.settle();
  assert.deepEqual(await keysOf(page), ['saved/codex:search'], 'two slow accounts cannot hide the first');
  await page.run(() => {
    for (const source of ['slow1', 'slow2']) window.tell({ t: 'source', source, event: { t: 'down', why: 'paused' } });
    window.tell({ t: 'access', access: { full: false, canAdd: false, rules: [] } });
  });
  await page.settle();
  assert.equal(await has(page, '.row .l2'), false);
  assert.equal(await page.run(() => document.querySelector('h1').textContent), '已暂停', 'the first saved frame tells why');
  await page.run(() => window.tell({ t: 'access', access: { full: true, canAdd: true, rules: [] } }));
  await page.settle();
  assert.equal(await page.run(() => document.querySelector('.row .l2').textContent), '保存的摘要');
  assert.equal((await messages('painted')).length, 1);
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
  // Below the home of the shell the page leads back to it, and leaves the account to it.
  await page.run(() => window.tell({ t: 'nested', on: true, native: [] }));
  await page.settle();
  await page.shoot('phone-nested');
  assert.equal(await page.run(() => !!document.querySelector('.home .cat')), false);
  await page.tap('.home .leave');
  assert.equal((await messages('leave')).length, 1);
  await page.tap('.home header button[aria-label="电脑和账号"]');
  assert.equal((await messages('page')).at(-1).page.name, 'connections');
  await page.run(() => window.tell({ t: 'nested', on: false, native: [] }));
  await page.settle();
  assert.equal(await page.run(() => !!document.querySelector('.home .leave')), false);
  await page.run(() => window.tell({ t: 'sources', sources: [] }));
  assert.deepEqual((await messages('start')).map((m) => m.on), [true, true, true, false, false, false]);
  const keyboard = async (height) => {
    await page.run((keyboard) => window.tell({ t: 'insets', insets: { top: 0, right: 0, bottom: 0, left: 0, keyboard } }), height);
    await page.settle();
  };
  const visible = () => page.run(() => document.querySelector('.app').clientHeight);
  const toolbar = () => page.run(() => {
    Object.defineProperty(window.visualViewport, 'height', { configurable: true, value: 441 });
    window.visualViewport.dispatchEvent(new Event('resize'));
  });
  await keyboard(360);
  await toolbar();
  assert.equal(await visible(), 500, 'Android already supplies the final height');
  await page.load('phone', { os: 'ios' });
  await keyboard(360);
  assert.equal(await visible(), 500, 'use the shell until WebKit has a measurement');
  await toolbar();
  assert.equal(await visible(), 441, 'avoid the keyboard accessory exactly once');
  await keyboard(0);
  assert.equal(await visible(), 860, 'discard a previous viewport on hide');
  assert.deepEqual(taken(), { foreign: [], complaints: [] });
  page.close();
  return 'installed bundle starts, adds and removes a saved connection once, opens native pages and leaves for the home of the shell';
});
