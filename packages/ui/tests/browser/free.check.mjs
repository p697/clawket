import { runCheck, waitFor } from './page.mjs';
import { finish, has, heard, keysOf, row, same, shown, start, tab } from './steps.mjs';

const target = row('codex:route');
const change = '.freeChoice .wideBtn';
const wait = (page, selector) => waitFor(() => has(page, selector), selector).then(page.settle);
const access = (agent) => ({ rules: [{ source: 'desk', agent, level: 'open' }] });
const tapRow = async (page, key) => {
  await page.run((name) => document.querySelector(name).scrollIntoView({ block: 'center' }), row(key));
  await page.settle();
  await page.tap(row(key));
};

async function open() {
  const current = access('claude-code');
  const page = await start({ language: 'zh-Hans', access: current });
  await page.tap(tab('all'));
  await page.tap(target);
  await wait(page, change);
  same([await heard(page, 'pro'), await heard(page, 'free')], [[], []]);
  same((await page.inspect()).problems, []);
  await page.shoot('free-choice', true);
  await page.keys('Escape');
  await page.set({ access: { ...current, nextSwitch: Date.now() + 3600000 } });
  await page.tap(target);
  await wait(page, change + ':disabled');
  await page.tap(change);
  same(await heard(page, 'free'), [], 'no change while cooling');
  await page.shoot('free-cooling', true);
  await page.set({ access: current });
  await wait(page, change + ':enabled');
  await page.tap(change);
  await wait(page, '.freeChoice [role=alert]');
  same(await has(page, '.right'), false, 'denial never opens or sells');
  await page.run(() => {
    const { host } = window.scripted;
    const { ask } = host;
    host.ask = async (request) => {
      if (request.t !== 'free') return ask(request);
      host.heard.push(request);
      const { source, agent } = request;
      const access = { rules: [{ source, agent, level: 'open' }] };
      host.set({ access });
      return host.access;
    };
  });
  await page.tap(change);
  await shown(page);
  same((await heard(page, 'free')).at(-1), { t: 'free', source: 'desk', agent: 'codex' });
  same(await heard(page, 'pro'), []);
  same(await has(page, row('claude-code:home') + ' .locked'), true, 'old Agent no longer open');
  finish(page);
}

async function stale() {
  const page = await start({ language: 'ar', textScale: 1.6, access: access('claude-code') });
  await page.tap(tab('all'));
  await page.tap(target);
  await wait(page, change);
  await page.shoot('free-rtl', true);
  same((await page.inspect()).problems, []);
  await page.run(() => {
    const { host } = window.scripted;
    host.ask = (request) => {
      host.heard.push(request);
      return new Promise((answer) => { window.done = () => answer(host.access); });
    };
  });
  await page.tap(change);
  await page.tap(change);
  same((await heard(page, 'free')).length, 1);
  await page.run(() => window.scripted.source.fall());
  await waitFor(async () => !(await has(page, change)), 'the disconnected source cannot be chosen');
  await page.run(() => window.scripted.source.rise());
  await page.set({ access: access('codex') });
  await page.run(() => window.done());
  await page.settle();
  same(await has(page, '.right'), false, 'a late answer cannot navigate after reconnection');
  finish(page);
}

async function create() {
  const page = await start({ access: access('codex') });
  await page.run(() => {
    const { source, host } = window.scripted;
    const off = source.on((event) => {
      if (event.t !== 'hello') return;
      off();
      const members = [{ id: 'keeper', name: 'Keeper' }, { id: 'aide', name: 'Aide', main: true }];
      const agents = event.host.agents.map((seat) => seat.id === 'openclaw' ? { ...seat, members } : seat);
      queueMicrotask(() => source.tell({ ...event, host: { ...event.host, agents } }));
    });
    source.start();
    const { ask } = host;
    host.ask = async (request) => {
      if (request.t !== 'free') return ask(request);
      host.heard.push(request);
      const { source, agent } = request;
      host.set({ access: { rules: [{ source, agent, person: 'desk/aide', main: true, level: 'open' }] } });
      return host.access;
    };
  });
  await page.tap(tab('all'));
  await tapRow(page, 'openclaw:group');
  same(await has(page, change), false, 'changing the agent would still leave that assistant locked');
  await tapRow(page, 'openclaw:main');
  await wait(page, change);
  await page.keys('Escape');
  await page.settle();
  await page.tap('.home [data-create]');
  const recipient = '[data-recipient="desk/openclaw/aide"]';
  await wait(page, recipient);
  await page.run(() => document.querySelector('.begin textarea').focus());
  await page.write('Keep this');
  same(await page.run(() => document.querySelector('.begin textarea').value), 'Keep this');
  await page.tap(recipient);
  await wait(page, change);
  await page.tap(change);
  await wait(page, recipient + '[aria-pressed=true]');
  same(await heard(page, 'free'), [{ t: 'free', source: 'desk', agent: 'openclaw' }]);
  same(await page.run(() => document.querySelector('.begin textarea').value), 'Keep this');
  same(await page.run(() => window.scripted.source.asked.some((key) => key.startsWith('create'))), false);
  finish(page);
}

async function search() {
  const page = await start({ scene: 'two', access: { loading: true } });
  await page.run(() => {
    window.queries = [];
    for (const source of window.scripted.sources) {
      const { ask } = source;
      source.ask = async (name, params) => {
        if (name !== 'find') return ask(name, params);
        window.queries.push(source.id);
        if (source.id !== 'desk') return { hits: [] };
        return { hits: ['openclaw:main', 'openclaw:group', 'codex:route'].map((key) => ({
          item: source.read(key).item, text: 'older-excerpt-' + key,
        })) };
      };
    }
  });
  await page.keys('Meta+k');
  await page.write('older-excerpt');
  await page.run(() => new Promise((done) => setTimeout(done, 400)));
  same(await page.run(() => window.queries), [], 'no remote search before access arrives');
  await page.set({ access: { rules: [
    { source: 'desk', agent: 'openclaw', main: true, level: 'open' },
    { source: 'desk', agent: 'openclaw', level: 'preview' },
  ] } });
  await wait(page, row('openclaw:main'));
  same(await keysOf(page), ['desk/openclaw:main'], 'neither previews nor locked conversations can give an excerpt');
  same(await page.run(() => window.queries), ['desk'], 'the other computer is entirely locked');
  await page.set({ access: { rules: [{ source: 'desk', keys: ['desk/openclaw:group'], level: 'open' }] } });
  same(await has(page, row('openclaw:main')), false, 'old results vanish even before the computer answers again');
  await wait(page, row('openclaw:group'));
  same(await keysOf(page), ['desk/openclaw:group']);
  await page.set({ access: { loading: true } });
  same(await keysOf(page), []);
  finish(page);
}

runCheck('free', async () => {
  await open();
  await stale();
  await create();
  await search();
  return 'choose a linked Agent, cooldown, denial, cancel, default assistant, drafts and search excerpts';
});
