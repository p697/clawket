import assert from 'node:assert/strict';
import { openPage, runCheck, speak, taken } from './page.mjs';

const devices = '.home .top > button:last-of-type';
const first = '.menu button';
const has = (page, selector) => page.run((name) => !!document.querySelector(name), selector);
const actions = (page, key) => page.run((name) => window.scripted.host.heard.filter((one) => one.t === name).length, key);

runCheck('pairing', async () => {
  const page = await openPage({ width: 390, touch: true });
  await page.load('phone-scripted', { kind: 'phone', language: 'zh-Hans', from: 'connection', calm: true,
    can: { scan: true, paste: true, classic: true, pages: ['connections', 'account'] } });
  assert.equal(await has(page, '.computers'), false, 'a saved connection never opens onboarding');
  await page.run(() => {
    const { host } = window.scripted;
    const original = host.ask;
    window.scanned = [];
    host.ask = async (query) => {
      if (query.t === 'paste') return { text: 'example-pasted-invitation', pics: [] };
      if (query.t !== 'scan') return original(query);
      window.scanned.push(query);
      return 'invalid';
    };
    host.linkService = { environment: 'preview', origin: 'https://example.invalid' };
  });
  await page.tap(devices);
  await page.tap(first);
  await page.tap('[data-scan]');
  assert.ok(await has(page, '.computers [role=alert]'));
  assert.equal(await actions(page, 'link/new'), 0);
  await page.tap('.computers .pill:not(.cancelPair)');
  assert.deepEqual(await page.run(() => window.scanned), [{ t: 'scan' }]);
  await page.tap('.computers .wideBtn');
  assert.deepEqual(await page.run(() => window.scanned.at(-1)), { t: 'scan', raw: 'example-pasted-invitation' });
  assert.equal(await actions(page, 'link/new'), 0);
  await page.keys('Escape');
  const external = () => page.run(() => window.scripted.host.tell({
    t: 'open', open: { do: 'pair', link: window.scripted.sampleLink() },
  })).then(page.settle);
  await external();
  assert.equal(await actions(page, 'link/new'), 0);
  assert.equal(await actions(page, 'opened'), 1);
  assert.equal(await page.run(() => document.body.innerText.includes(window.scripted.sampleLink())), false);
  await page.shoot('confirm-computer', true);
  await page.tap('.cancelPair');
  assert.equal(await actions(page, 'link/new'), 0);
  await external();
  await page.tap('.computers .wideBtn');
  assert.equal(await actions(page, 'link/new'), 1);
  assert.ok(await has(page, '.computers [role=alert]'));
  await page.keys('Escape');
  await page.run(() => {
    const { host } = window.scripted;
    host.links = [{ id: 'one', name: 'Desk' }, { id: 'two', name: 'Notebook' }];
    host.tell({ t: 'links', links: host.links });
  });
  await page.tap(devices);
  await page.tap(first);
  await page.shoot('pairing-list', true);
  assert.deepEqual((await page.inspect()).problems, []);
  await speak(page, 'ar');
  await page.set({ textScale: 1.6, scheme: 'dark' });
  assert.deepEqual((await page.inspect()).problems, []);
  await page.tap('.computer:last-of-type .disconnect');
  assert.equal(await actions(page, 'link/drop'), 0);
  await page.tap('.computers .wideBtn');
  assert.deepEqual(await page.run(() => window.scripted.host.heard.filter((one) => one.t === 'link/drop')), [{ t: 'link/drop', id: 'two' }]);
  await page.keys('Escape');
  await page.tap(devices);
  await page.tap('.menu button:nth-of-type(2)');
  assert.equal(await page.run(() => window.scripted.host.heard.find((one) => one.t === 'page')?.page.name), 'connections');
  assert.deepEqual(taken(), { foreign: [], complaints: [] });
  page.close();
  return 'scanner errors, deliberate acceptance, disconnect one computer and keep the original phone settings';
});
