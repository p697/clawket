import assert from 'node:assert/strict';
import { openPage, runCheck, waitFor } from './page.mjs';

runCheck('native-actions', async () => {
  const page = await openPage({ width: 390, touch: true, fingers: true });
  await page.load('phone-scripted', {
    from: 'connection', kind: 'phone', language: 'zh-Hans', calm: true, insets: { top: 44, bottom: 34 },
    can: { favorites: true, share: true, poster: true, pages: ['agent'] },
  });
  await page.run(() => {
    const { host } = window.scripted;
    const ask = host.ask;
    host.ask = async (m) => {
      if (!['poster', 'favorites'].includes(m.t)) return ask(m);
      host.heard.push(m);
      return m.t === 'favorites' ? [] : { done: true };
    };
  });
  const click = async (selector, label) => {
    await waitFor(() => page.run((query, word) => [...document.querySelectorAll(query)]
      .some((node) => node.textContent.includes(word)), selector, label), label);
    await page.run((query, word) => [...document.querySelectorAll(query)]
      .find((node) => node.textContent.includes(word)).click(), selector, label);
  };
  await page.tap('.row[data-key$="claude-code:home"]');
  await waitFor(() => page.run(() => !!document.querySelector('.turn [data-options]')), 'old conversation');
  await page.tap('.turn [data-options]');
  await waitFor(() => page.run(() => !!document.querySelector('.extract')), 'reply');
  const selected = await page.run(() => document.querySelector('.extract').textContent);
  await page.shoot('native-poster');
  assert.equal(await page.run(() => {
    const buttons = [...document.querySelectorAll('.messageTools .actions button')];
    return buttons.length === 6 && buttons.every((button) => button.scrollWidth <= button.clientWidth && button.offsetHeight < 63);
  }), true);
  await click('.messageTools .actions button', '生成海报');
  const [poster] = await page.run(() => window.scripted.host.heard.filter((m) => m.t === 'poster'));
  assert.equal(poster.key, 'desk/claude-code:home');
  assert.equal(poster.turns.length, 1);
  assert.equal(poster.turns[0].reply[0].text, selected);
  assert.equal(poster.turns[0].me, undefined);
  await page.tap('[data-commands]');
  await page.shoot('native-manage');
  await click('.menu button', '管理');
  assert.deepEqual(await page.run(() => window.scripted.host.heard.filter((m) => m.t === 'page').at(-1)?.page),
    { name: 'agent', agent: 'claude-code', source: 'desk' });
  page.close();
  return 'saved phone account, selected assistant text and native management destination';
});
