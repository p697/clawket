import assert from 'node:assert/strict';
import { openPage, runCheck, speak, taken, waitFor } from './page.mjs';

const devices = '.home .top > button:last-of-type';
const first = '.menu button';
const has = (page, selector) => page.run((name) => !!document.querySelector(name), selector);
const actions = (page, key) => page.run((name) => window.scripted.host.heard.filter((one) => one.t === name).length, key);

/** Keep the debounce pending even on a slow machine. Only explicit save can hand over the drafts. */
async function lastWords() {
  const page = await openPage({ width: 390, touch: true });
  await page.load('phone-scripted', { kind: 'phone', language: 'zh-Hans', scene: 'phone', calm: true,
    can: { scan: true, classic: true, pages: ['connections', 'account'] } });
  await page.run(() => {
    const { host } = window.scripted;
    host.links = [{ id: 'desk', key: 'test-key', name: 'Studio' }];
    host.tell({ t: 'links', links: host.links });
    const ask = host.ask;
    host.ask = async (query) => {
      if (query.t !== 'copy') return ask(query);
      host.heard.push(query);
      return true;
    };
    const wait = window.setTimeout;
    window.setTimeout = (work, ms, ...rest) => wait(work, ms === 300 ? 60_000 : ms, ...rest);
  });
  assert.equal(await has(page, '.computers'), false);
  const type = async (text) => {
    await page.tap('.row[data-key="desk/claude-code:home"]');
    await waitFor(() => has(page, '.composer textarea'), 'a live composer');
    await page.run(() => {
      const field = document.querySelector('.composer textarea');
      field.focus();
      field.select();
    });
    await page.write(text);
    await page.tap('[data-back]');
  };
  const trace = () => page.run(() => window.scripted.host.heard
    .filter(({ t }) => ['keep/draft', 'classic', 'link/drop'].includes(t))
    .map(({ t, key, id, draft }) => [t, key ?? id ?? '', draft?.text ?? '']));
  await type('还没有发');
  await page.tap(devices);
  await page.tap(first);
  await page.tap('.disconnect');
  assert.deepEqual(await trace(), []);
  await page.shoot('disconnect-unsent', true);
  await page.tap('[data-copy-unsent]');
  assert.equal(await page.run(() => window.scripted.host.heard.find((one) => one.t === 'copy')?.text), '还没有发');
  await page.tap('.cancelPair');
  assert.deepEqual(await trace(), []);
  await page.tap('.disconnect');
  await page.tap('.computers .wideBtn');
  assert.deepEqual(await trace(), [['keep/draft', 'desk/claude-code:home', '还没有发'], ['link/drop', 'desk', '']]);
  await page.keys('Escape');
  await type('切换前的修改');
  await page.tap(devices);
  await page.tap('.menu button:last-of-type');
  assert.equal(await actions(page, 'classic'), 0);
  await page.tap('.sheetBody .wideBtn');
  assert.deepEqual((await trace()).slice(2), [['keep/draft', 'desk/claude-code:home', '切换前的修改'], ['classic', '', '']]);
  assert.deepEqual(await page.run(() => window.scripted.sources[1].asked.filter((one) => one.startsWith('conv'))), []);
  page.close();
}

async function revocation() {
  const page = await openPage({ width: 390, touch: true });
  await page.load('phone-scripted', { kind: 'phone', language: 'zh-Hans', scene: 'two', calm: true,
    can: { scan: true, pages: ['connections', 'account'] } });
  await page.run(() => {
    const { host, sources } = window.scripted;
    host.links = [{ id: 'desk', key: 'one', name: 'Studio' }, { id: 'notebook', key: 'two', name: 'Notebook' }];
    host.tell({ t: 'links', links: host.links });
    host.tell({ t: 'draft', key: 'desk/claude-code:home', draft: { text: '在第一台' } });
    host.tell({ t: 'draft', key: 'notebook/claude-code:deploy', draft: { text: '在第二台' } });
    const send = host.send;
    host.send = (query) => {
      send(query);
      if (query.t !== 'link/drop') return;
      host.links = host.links.filter(({ id }) => query.id !== id);
      host.tell({ t: 'links', links: host.links });
    };
    sources[1].fall('needs-you');
  });
  await page.settle();
  assert.equal(await actions(page, 'link/drop'), 0, 'a missing pairing alone never removes the connection');
  await page.run(() => window.scripted.sources[0].fall('removed'));
  await waitFor(() => has(page, '[data-copy-unsent]'), 'a copy of the revoked draft');
  assert.equal(await page.run(() => document.querySelector('.unsent p').innerText), '在第一台');
  assert.equal(await page.run(() => document.querySelector('.unsent').innerText.includes('在第二台')), false);
  assert.equal(await actions(page, 'link/drop'), 1);
  await page.settle();
  await page.shoot('revoked-unsent', true);
  await page.tap('.computers .wideBtn');
  await page.tap(devices);
  await page.tap(first);
  await page.tap('.disconnect');
  assert.equal(await page.run(() => document.querySelector('.unsent p').innerText), '在第二台');
  assert.deepEqual((await page.inspect()).problems, []);
  page.close();
}

runCheck('pairing', async () => {
  await lastWords();
  await revocation();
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
