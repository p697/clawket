import assert from 'node:assert/strict';
import { openPage, runCheck, taken, waitFor } from './page.mjs';

const key = 'claude-code:home';
const input = '.composer textarea';
const has = (page, selector) => page.run((name) => !!document.querySelector(name), selector);
const compose = async (page, text) => {
  await page.run((name) => document.querySelector(name).focus(), input);
  await page.write(text);
};
async function start(page, enabled = true) {
  await page.load('phone-scripted', { kind: 'phone', language: 'zh-Hans', calm: true });
  await page.run((enabled) => {
    const { source } = window.scripted;
    const { ask } = source;
    window.commands = [];
    source.ask = async (name, params) => {
      window.commands.push({ name, ...params });
      if (name === 'skills') return [
        { name: 'Menu prices', kind: 'skill', id: 'shop/menu', about: 'Update a price list', insert: '$menu ' },
        { name: 'Coffee', kind: 'command', id: 'shop/coffee', insert: '/coffee' },
      ];
      if (name === 'find') {
        const item = source.read(params.key).item;
        return { hits: [
          { item, text: 'coffee beans', turn: 'old/coffee' },
          { item: { ...item, key: 'codex:week' }, text: 'private coffee', turn: 'other' },
        ] };
      }
      if (name === 'conv' && params.cursor) return { ...source.read(params.key), cursor: undefined,
        turns: [{ id: 'old/coffee', me: { text: 'coffee beans' }, reply: [] }] };
      return ask(name, params);
    };
    const off = source.on((event) => {
      if (event.t !== 'hello') return;
      off();
      const { host } = event;
      queueMicrotask(() => source.tell({ t: 'host', host: { ...host, can: { ...host.can, skills: enabled, find: enabled } } }));
    });
    source.start();
  }, enabled);
  await page.settle();
  await page.tap(`.row[data-key$="${key}"]`);
  await waitFor(() => has(page, input), 'input');
}

runCheck('suggestions', async () => {
  const page = await openPage({ width: 390, touch: true });
  const called = (type) => page.run((type) => window.commands.filter(({ name }) => name === type), type);
  await start(page, false);
  await compose(page, '/');
  assert.equal(await has(page, '.suggestions'), false);
  assert.deepEqual(await called('skills'), []);
  await start(page);
  assert.deepEqual(await called('skills'), []);
  await page.keys('Meta+f');
  await waitFor(() => has(page, '.findInput input'), 'find field');
  await page.write('coffee');
  await waitFor(() => has(page, '[data-result] mark'), 'older result');
  assert.equal((await called('find'))[0].key, key);
  assert.equal(await page.run(() => document.body.innerText.includes('private coffee')), false);
  assert.equal((await called('conv')).some((call) => call.cursor), false);
  await page.tap('[data-result]');
  await waitFor(() => has(page, '[data-turn="old/coffee"]'), 'earlier history');
  assert.equal((await called('conv')).filter((call) => call.cursor).length, 1);
  await compose(page, '/');
  await waitFor(() => has(page, '.suggestion'), 'skills');
  await page.shoot('skills', true);
  assert.deepEqual((await page.inspect()).problems, []);
  await compose(page, 'men');
  assert.equal(await page.run(() => document.querySelectorAll('.suggestion').length), 1);
  assert.equal((await called('skills'))[0].key, key);
  await page.keys('Enter');
  await waitFor(() => has(page, '.skillPrefix'), 'chip');
  assert.deepEqual(await called('send'), []);
  await compose(page, 'check');
  await page.tap('.sendMessage');
  await waitFor(async () => (await called('send')).length === 1, 'send');
  assert.equal((await called('send'))[0].text, '$menu check');
  await page.tap('[data-back]');
  await page.run(() => window.scripted.host.tell({ t: 'open', open: { do: 'new', key: 'desk/codex:week', start: 'skills', draft: 'My list' } }));
  await waitFor(() => has(page, '.begin .suggestion'), 'widget');
  await page.tap('.suggestion');
  assert.equal(await page.run(() => document.querySelector('.begin textarea').value), 'My list');
  await page.tap('.skillPrefix');
  assert.equal(await page.run(() => document.querySelector('.begin textarea').value), 'My list');
  assert.deepEqual(await called('create'), []);
  assert.deepEqual(taken(), { foreign: [], complaints: [] });
  page.close();
  return 'commands scoped to one room, explicit skill send, widget preserving a draft and scoped earlier results';
});
