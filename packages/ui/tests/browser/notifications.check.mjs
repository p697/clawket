import assert from 'node:assert/strict';
import { openPage, runCheck, waitFor } from './page.mjs';

runCheck('notifications', async () => {
  const page = await openPage({ width: 390, touch: true });
  await page.load('phone-scripted', { kind: 'phone', language: 'zh-Hans', scene: 'phone', calm: true,
    can: { scan: true, notify: 'no', pages: [] } });
  await page.run(() => {
    const { host, source } = window.scripted;
    host.links = [{ id: 'desk', key: 'test-key', name: 'Studio' }];
    host.tell({ t: 'links', links: host.links });
    const ask = host.ask;
    const computer = source.ask;
    window.registered = [];
    source.ask = async (name, params) => {
      if (name !== 'push') return computer(name, params);
      window.registered.push(params.on && params.body);
      return {};
    };
    host.ask = async (query) => {
      if (query.t === 'push') {
        const notify = query.on ? 'on' : 'ask';
        host.set({ can: { notify, notifyBody: query.body ?? true } });
        return notify;
      }
      if (query.t === 'push/reg') return host.can.notify === 'on' ? { on: true, body: host.can.notifyBody } : { on: false };
      return ask(query);
    };
    source.tell({ t: 'host', host: { name: 'Studio', version: '4.0.0', since: 0, onboarded: true,
      ready: true, can: { push: true }, devices: [], agents: [] } });
  });
  await page.tap('.home .top > button:last-of-type');
  await waitFor(() => page.run(() => !!document.querySelector('.computers')), 'connected computers');
  const count = () => page.run(() => document.querySelectorAll('.noticeOptions input').length);
  assert.equal(await count(), 0);
  await page.run(() => window.scripted.host.set({ can: { notify: 'ask' } }));
  await waitFor(async () => (await count()) === 1, 'an explicit opt in');
  await page.tap('.noticeOptions input');
  await waitFor(async () => (await count()) === 2 && await page.run(() => window.registered.at(-1) === true), 'previews');
  await page.tap('.noticeOptions label:last-of-type input');
  await waitFor(() => page.run(() => window.registered.at(-1) === false), 'hidden previews');
  await page.shoot('notification-privacy', true);
  assert.equal(await page.run(() => document.querySelector('.noticeOptions label:last-of-type input').checked), false);
  assert.deepEqual((await page.inspect()).problems, []);
  await page.run(() => window.scripted.host.set({ scheme: 'dark', language: 'ar', textScale: 1.35 }));
  await waitFor(() => page.run(() => document.documentElement.dir === 'rtl'), 'Arabic device sheet');
  await page.shoot('notification-privacy-dark-rtl', true);
  assert.deepEqual((await page.inspect()).problems, []);
  await page.run(() => window.scripted.host.set({ can: { notify: 'no' } }));
  await waitFor(async () => (await count()) === 0, 'unavailable delivery');
  page.close();
});
