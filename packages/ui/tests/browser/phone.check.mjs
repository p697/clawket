// Product entry, not the page that starts with scripted sources. Only the native host is a stand-in.
import assert from 'node:assert/strict';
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
  return 'installed bundle starts, adds and removes a saved connection once, opens native pages and confirms the switch back';
});
