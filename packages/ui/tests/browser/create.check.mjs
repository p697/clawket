import assert from 'node:assert/strict';
import { openPage, runCheck, speak, taken, waitFor } from './page.mjs';

const create = '.home .top [data-create]';
const write = '.begin textarea';
const agent = (token) => `[data-recipient="${token}"]`;
const project = (id) => `[data-project="${id}"]`;
const has = (page, selector) => page.run((name) => !!document.querySelector(name), selector);
const commands = (page, key) => page.run((name) => window.commands.filter((one) => one.name === name), key);
const clear = async (page) => {
  assert.deepEqual((await page.inspect()).problems, []);
  assert.deepEqual(taken(), { foreign: [], complaints: [] });
};
const set = async (page, selector, value) => {
  await page.run((name) => {
    const input = document.querySelector(name);
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }, selector);
  await page.write(value);
};

async function start(page, scene) {
  await page.load('phone-scripted', { kind: 'phone', language: 'zh-Hans', calm: true, scene });
  await page.run(() => {
    const { sources } = window.scripted;
    window.commands = [];
    for (const source of sources) {
      const { id, ask } = source;
      const picker = {
        now: { model: 'basic', speed: 'standard' },
        models: [
          { id: 'basic', name: 'Everyday', levels: [], speeds: [] },
          {
            id: 'other', name: 'Workshop', levels: [{ id: 'low' }, { id: 'high' }], level: 'low',
            speeds: [{ id: 'fast', times: 2, more: true }, { id: 'ultrafast', paid: true }],
          },
        ],
      };
      source.ask = async (name, params) => {
        window.commands.push({ name, id, ...params });
        if (name === 'check') return {};
        if (name === 'projects') return [
          { id: 'shop', name: 'Coffee shop', path: `/${id}/shop`, repo: 'one', at: 2 },
          { id: 'cove', name: 'Cove', path: `/${id}/cove`, repo: id, at: 1 },
        ];
        if (name === 'models') return picker;
        if (name === 'model') return { ...picker, now: { ...picker.now, ...params } };
        return ask(name, params);
      };
      const off = source.on((event) => {
        if (event.t !== 'hello') return;
        off();
        const host = { ...event.host, agents: event.host.agents.map((one) => ({ ...one, may: [...one.may, 'model'] })) };
        queueMicrotask(() => source.tell({ t: 'host', host: { ...host, can: { ...host.can, models: true, check: true } } }));
      });
      source.start();
    }
  });
  await page.settle();
}

/** The seat owns the button, the folder list and the model. No passive load opens a deep list. */
async function choice(page) {
  await start(page, 'two');
  await page.tap(create);
  await page.tap(agent('desk/claude-code'));
  assert.ok(await has(page, '.claudeInfo'));
  assert.equal((await commands(page, 'check')).filter((o) => o.agent === 'claude-code').length, 0);
  await page.shoot('new-info', true);
  await clear(page);
  await page.tap('.claudeInfo .wideBtn');
  assert.deepEqual((await commands(page, 'check')).filter((one) => one.agent === 'claude-code').map((one) => one.id), ['desk']);
  await page.tap('.projectChip');
  assert.ok(await has(page, project('desk/shop')));
  assert.equal(await has(page, project('notebook/shop')), false);
  await page.tap(project('desk/shop'));
  await set(page, write, 'Update the opening hours');
  assert.deepEqual((await commands(page, 'models')).filter((one) => one.open), []);
  await page.shoot('new-message', true);
  await clear(page);
  await page.tap('.modelChip:not(.projectChip)');
  const choose = async (value) => {
    await page.run((text) => [...document.querySelectorAll('.models .choiceRow')].find((row) => row.innerText.includes(text)).click(), value);
    await page.settle();
  };
  await choose('Workshop');
  await page.run(() => document.querySelectorAll('.modelRows h3')[0].nextElementSibling.nextElementSibling.nextElementSibling.click());
  await page.settle();
  await page.run(() => document.querySelectorAll('.modelRows h3')[1].nextElementSibling.nextElementSibling.click());
  await page.settle();
  await page.shoot('new-model', true);
  await clear(page);
  await page.tap('.models .wideBtn');
  assert.equal((await commands(page, 'models')).filter((one) => one.open).length, 1);
  const chip = () => page.run(() => document.querySelector('.composeChoices').innerText);
  assert.match(await chip(), /Workshop/);
  await page.tap(agent('notebook/claude-code'));
  assert.match(await chip(), /Coffee shop/);
  assert.doesNotMatch(await chip(), /Workshop/);
  assert.equal((await commands(page, 'models')).at(-1).project, 'shop');
  await page.tap('.projectChip');
  assert.equal(await has(page, project('desk/shop')), false);
  await page.tap(project('notebook/cove'));
  await page.tap(agent('desk/claude-code'));
  assert.match(await chip(), /Coffee shop/);
  assert.match(await chip(), /Workshop/);
  await page.tap(agent('notebook/claude-code'));
  assert.match(await chip(), /Cove/);
  assert.equal((await commands(page, 'models')).filter((one) => one.open).length, 1);
  await page.tap('.begin .sendMessage');
  await waitFor(() => has(page, '.turn'), 'new conversation');
  const [first] = await commands(page, 'create');
  assert.deepEqual([first.id, first.place, first.agent, first.model, first.level, first.speed, first.text],
    ['notebook', 'cove', 'claude-code', undefined, undefined, undefined, 'Update the opening hours']);
  await page.tap('[data-back]');
  await page.tap(create);
  assert.equal(await page.run(() => document.querySelector('[data-recipient][aria-pressed=true]').dataset.recipient), 'notebook/claude-code');
  assert.match(await chip(), /Cove/);
  await page.tap(agent('desk/claude-code'));
  await set(page, write, 'Update this copy too');
  await page.tap('.begin .sendMessage');
  await waitFor(() => has(page, '.turn'), 'another new conversation');
  const second = (await commands(page, 'create')).at(-1);
  assert.deepEqual([second.id, second.agent, second.place, second.model, second.level, second.speed],
    ['desk', 'claude-code', 'shop', 'other', 'high', 'fast']);
  await waitFor(() => has(page, '.composer .modelChip'), 'conversation model');
  await page.tap('.composer .modelChip');
  await choose('Workshop');
  await page.tap('.models .wideBtn');
  const active = (await commands(page, 'model')).at(-1);
  assert.deepEqual([active.id, active.model], ['desk', 'other']);
  assert.equal((await commands(page, 'models')).at(-1).agent, 'claude-code');
  await clear(page);

  await page.tap('[data-back]');
  await page.tap(create);
  await page.tap('.modelChip:not(.projectChip)');
  await page.run(() => document.querySelectorAll('.modelRows h3')[1].nextElementSibling.nextElementSibling.nextElementSibling.click());
  await page.settle();
  await page.tap('.models .wideBtn');
  assert.match(await chip(), /极速/);
  await page.keys('Escape');
  await page.tap(create);
  assert.match(await chip(), /Workshop/);
  assert.doesNotMatch(await chip(), /极速/);
  await clear(page);
}

async function share(page) {
  await start(page, 'day');
  const send = (text) => page.run((text) => window.scripted.host.tell({ t: 'open', open: {
    do: 'share', id: 'share-menu', text, pics: [],
  } }), text).then(page.settle);
  await send('Menu');
  assert.equal((await commands(page, 'check')).length, 0);
  await page.tap(agent('desk/codex'));
  await set(page, write, ' times');
  await send('See also');
  assert.equal(await page.run(() => document.querySelector('.begin textarea').value), 'See also\n\nMenu times');
  assert.equal((await commands(page, 'create')).length, 0);
  assert.equal((await commands(page, 'models')).filter((one) => one.open).length, 0);
  await page.run(() => window.scripted.source.fall());
  await page.settle();
  assert.equal(await page.run(() => document.querySelector('.begin .sendMessage').disabled), true);
  await page.keys('Escape');
  await page.run(() => window.scripted.source.rise());
  await page.set({ access: { rules: [{ source: 'desk', agent: 'codex', level: 'open' }] } });
  await page.tap(create);
  await page.tap(agent('desk/claude-code'));
  await page.tap('.freeChoice .pill');
  assert.equal(await page.run(() => window.scripted.host.heard.filter(({ t }) => t === 'pro').length), 1);
  assert.equal(await page.run(() => document.querySelector('[data-recipient][aria-pressed=true]').dataset.recipient), 'desk/codex');
  await speak(page, 'ar');
  await page.set({ textScale: 1.6, scheme: 'dark' });
  await page.shoot('new-ar', true);
  await clear(page);
}

runCheck('create', async () => {
  const page = await openPage({ width: 390, touch: true });
  await choice(page);
  await share(page);
  page.close();
  return 'two computers, scoped projects and models, recording a deliberate choice, sharing and rights';
});
