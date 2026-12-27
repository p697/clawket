import assert from 'node:assert/strict';
import { openPage, runCheck, speak, taken, waitFor } from './page.mjs';

const has = (page, selector) => page.run((name) => !!document.querySelector(name), selector);
const wait = (page, selector) => waitFor(() => has(page, selector), selector).then(page.settle);
const control = '.composer [data-permissions]';
const target = '.row[data-key="desk/codex:route"]';
const full = '[data-mode="full-access"]';
const regular = '[data-mode="workspace"]';
const cancel = '.permissions .pill';
const decisions = (page) => page.run(() => window.changed);
const choose = async (page) => {
  await page.tap(control);
  await wait(page, regular);
};

/** A simulated computer with one conversation, which permits writing only after a decision. */
async function start(page, options = {}) {
  await page.load('phone-scripted', { kind: 'phone', language: 'zh-Hans', calm: true, can: { pages: ['thread'] },
    from: options.native ? 'connection' : 'link' });
  await page.run((options) => {
    const { source, host } = window.scripted;
    window.changed = [];
    window.failure = '';
    const { ask } = source;
    const key = 'codex:route';
    const shared = !options.native;
    let now;
    const gate = { how: 'no', why: { say: 'route.confirmSettings' }, ...(!shared && { page: 'thread' }) };
    const show = () => ({
      ...source.read(key), route: now ? { how: 'send' } : gate, asOf: Date.now(),
    });
    host.tell({ t: 'draft', key: 'desk/' + key, draft: { text: '先保留这句话' } });
    source.ask = async (name, data) => {
      if (name === 'conv' && data.key === key) return show();
      if (name !== 'permissions') return ask(name, data);
      if (data.mode) {
        window.changed.push(data);
        if (window.failure === 'denied') throw new Error('denied');
        if (window.failure !== 'receipt') now = data.mode;
      }
      return {
        unencrypted: options.insecure || undefined, ...(!now ? { requiresConfirmation: true } : { now }),
        modes: [
          { id: 'read-only', name: { say: 'ask.readOnly' } }, { id: 'workspace', name: { say: 'ask.workspace' } },
          { id: 'full-access', name: { say: 'ask.fullAccess' }, full: true }, { id: 'new-unknown', name: 'Unknown' },
        ],
      };
    };
    const off = source.on((event) => {
      if (event.t !== 'hello') return;
      off();
      const computer = { ...event.host, agents: event.host.agents.map((seat) => ({ ...seat, modes: shared })) };
      computer.can = { ...computer.can, permissions: shared };
      queueMicrotask(() => source.tell({ ...event, host: computer, me: { ...event.me, write: !options.viewer } }));
    });
    source.start();
  }, options);
  await page.settle();
  await page.tap(target);
  await wait(page, '.savedDraft');
}

runCheck('permissions', async () => {
  const page = await openPage({ width: 390, touch: true });
  await start(page, { insecure: true });
  assert.equal(await has(page, '.sendMessage'), false);
  await choose(page);
  assert.equal(await has(page, '[data-mode][aria-pressed=true]'), false);
  assert.equal(await has(page, '[data-mode="new-unknown"]'), false);
  assert.match(await page.run(() => document.querySelector('.permissions').innerText), /未加密/);
  await page.shoot('permissions', true);
  await page.tap(full);
  assert.deepEqual(await decisions(page), []);
  assert.equal(await has(page, '.permissions .wideBtn'), true);
  await page.shoot('permissions-confirm', true);
  await page.tap(cancel);
  assert.deepEqual(await decisions(page), []);
  await page.tap(regular);
  await wait(page, '.composer textarea');
  assert.deepEqual(await decisions(page), [{ key: 'codex:route', mode: 'workspace' }]);
  assert.equal(await page.run(() => document.querySelector('.composer textarea').value), '先保留这句话');
  await choose(page);
  assert.ok(await has(page, regular + '[aria-pressed=true]'));
  await page.tap(full);
  await page.tap('.permissions .wideBtn');
  assert.deepEqual(await decisions(page), [{ key: 'codex:route', mode: 'workspace' }, { key: 'codex:route', mode: 'full-access' }]);
  assert.equal(await page.run(() => window.scripted.source.asked.some((command) => command.startsWith('send '))), false);

  await page.resize(1100);
  await choose(page);
  await page.tap(full);
  await page.resize(390);
  assert.ok(await has(page, '.permissions .wideBtn'));
  await page.run(() => window.scripted.host.tell({ t: 'back' }));
  await page.settle();
  assert.equal(await has(page, '.permissions'), false);
  assert.ok(await has(page, '.composer textarea'), 'the dialog leaves before its conversation');
  await choose(page);
  await speak(page, 'ar');
  await page.set({ textScale: 1.6, scheme: 'dark' });
  assert.deepEqual((await page.inspect()).problems, []);
  await page.keys('Escape');
  assert.equal((await decisions(page)).length, 2);

  await start(page);
  for (const failure of ['denied', 'receipt']) {
    await page.run((reason) => { window.failure = reason; }, failure);
    await choose(page);
    await page.tap(regular);
    await wait(page, '.permissions [role=alert]');
    assert.equal(await has(page, '.sendMessage'), false);
    await page.keys('Escape');
  }
  await start(page, { viewer: true });
  assert.equal(await has(page, control), false);
  assert.deepEqual(await decisions(page), []);
  await start(page, { native: true });
  await page.tap(control);
  assert.deepEqual(await page.run(() => window.scripted.host.heard.find(({ t }) => t === 'page')?.page), {
    name: 'thread', key: 'desk/codex:route',
  });
  assert.deepEqual(await decisions(page), []);
  assert.deepEqual(taken(), { foreign: [], complaints: [] });
  page.close();
  return 'permissions on request, explicit full access, updated route, no automatic send, old connection fallback';
});
