// What the user does with the list: with a finger, a mouse and keys, in both reading directions, with one or more computers.
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { openPage, runCheck, speak, taken, waitFor } from './page.mjs';

const TABS = ['mine', 'working', 'all'];
const tab = (name) => `[data-tab=${name}]`;
const row = (key) => `.row[data-key$="${key}"]`;
let steps = 0;
/** One sentence that has to be true. */
const same = (found, wanted, what) => {
  steps += 1;
  assert.deepEqual(found, wanted, what);
};

const keysOf = (page) => page.run(() => [...document.querySelectorAll('.rowBox[data-id] > .row')].map((one) => one.dataset.key));
const title = (page) => page.run(() => document.querySelector('h1').textContent);
const chosen = (page) => page.run(() => document.querySelector('[role=tab][aria-selected=true]').dataset.tab);
const heard = (page, kind) => page.run((t) => window.scripted.host.heard.filter((one) => one.t === t), kind);
const has = (page, selector) => page.run((name) => document.querySelector(name) !== null, selector);
const boxOf = (page, selector) => page.run((name) => {
  const { bottom, height, left, right, top, width } = document.querySelector(name).getBoundingClientRect();
  return { bottom, height, left, right, top, width, x: left + width / 2, y: top + height / 2 };
}, selector);
/** Taps a menu entry, a button or a project by the words on it. */
async function choose(page, selector, words) {
  await page.run((name, text) => [...document.querySelectorAll(name)].find((one) => (one.ariaLabel ?? one.innerText).includes(text)).click(), selector, words);
  await page.settle();
}
const shown = (page) => waitFor(() => has(page, '.right .bubble'), 'the conversation');
const gone = (page) => waitFor(async () => !(await has(page, '.right')), 'the list');

async function start(options, { width = 390, touch = true } = {}) {
  const page = await openPage({ width, touch, fingers: touch });
  await page.load('phone-scripted', { kind: touch ? 'phone' : 'web', language: 'en', calm: true, ...options });
  return page;
}

function finish(page) {
  same(taken(), { foreign: [], complaints: [] }, 'the page complained');
  page.close();
}

async function keepsItsPlace() {
  const page = await start({ scene: 'long' });
  await page.tap(tab('all'));
  await page.run(() => document.querySelector('.list').scrollTo(0, 900));
  const top = () => page.run(() => document.querySelector('.list').scrollTop);
  const before = await top();
  await page.tap(row('more-6'));
  await shown(page);
  same((await heard(page, 'nav')).at(-1), { t: 'nav', view: 'conv', depth: 1, modal: false, key: 'desk/claude-code:more-6' });
  await page.run(() => window.scripted.host.tell({ t: 'back' }));
  await gone(page);
  same([await chosen(page), await top()], ['all', before], 'the list has moved');
  same((await heard(page, 'nav')).at(-1), { t: 'nav', view: 'home', depth: 0, modal: false });

  // Scrolling draws more rows first and asks the computer for older ones last.
  const reached = async (count) => {
    await waitFor(async () => {
      await page.run(() => document.querySelector('.list').scrollBy(0, 1e6));
      await page.settle();
      return (await keysOf(page)).length >= count;
    }, `${count} rows`);
    return new Set(await keysOf(page)).size;
  };
  same(await reached(163), 163, 'rows are missing');
  same(await has(page, '.list > button.offline'), false, 'there is nothing older');
  await page.run(() => window.scripted.host.tell({ t: 'top' }));
  same(await top(), 0);
  finish(page);
}

async function filters() {
  const page = await start({});
  const counts = () => page.run((names) => names.slice(0, 2).map((name) => Number(document.querySelector(`[data-tab=${name}] small`)?.innerText ?? 0)), TABS);
  same([await title(page), await counts()], ['4 things need you', [4, 1]]);
  await choose(page, '.projects button', 'Hillside Cafe');
  same(await counts(), [2, 0], 'the project');
  same(await title(page), '4 things need you', 'the title counts everything');
  same(await keysOf(page), ['desk/claude-code:home', 'desk/claude-code:deploy', 'desk/claude-code:logo']);
  await page.tap('.who');
  await choose(page, '.menu button', 'Codex');
  same([await keysOf(page), await page.run(() => document.querySelector('.empty p').innerText)], [[], 'Nothing here needs you']);
  await choose(page, '.empty .pill', 'Clear filter');
  same(await counts(), [4, 1], 'cleared');
  await page.tap('.who');
  await choose(page, '.menu button', 'Codex');
  await page.tap(tab('all'));
  same((await keysOf(page)).every((key) => key.startsWith('desk/codex')), true, 'another Agent');
  finish(page);
}

/** The way a finger goes to uncover the button: against the reading direction. */
async function swipes(language, along) {
  const page = await start({ language });
  const swipe = async (key, by, down = 0) => {
    const { x, y } = await boxOf(page, row(key));
    await page.finger([[x, y], [x + by * along, y + down]]);
  };
  await swipe('claude-code:home', 90);
  same(await has(page, '.swipe'), false, 'the wrong way');
  await swipe('claude-code:home', -20, 90);
  same(await has(page, '.swipe'), false, 'scrolling');
  await swipe('claude-code:home', -30);
  same(await has(page, '.swipe'), false, 'too short');
  await page.run(() => document.querySelector('.list').scrollTo(0, 0));
  await swipe('claude-code:home', -70);
  const [button, box] = [await boxOf(page, '.swipe'), await boxOf(page, '.rowBox')];
  same(along > 0 ? Math.round(button.right) : Math.round(button.left), along > 0 ? Math.round(box.right) : Math.round(box.left), 'the button is at the end of the line');
  const pulled = await boxOf(page, row('claude-code:home'));
  same(Math.round((pulled.left - box.left) * along), -Math.round(button.width), 'the row has moved by the button');
  same((await page.inspect()).problems, []);
  same(await has(page, '.right'), false, 'a swipe opens nothing');
  await page.tap('.swipe');
  same(await has(page, row('claude-code:home')), false, 'put away');
  same(await page.run(() => window.scripted.source.asked.filter((one) => one.startsWith('mark'))), ['mark claude-code:home']);

  // The page over the list follows a finger from the edge where lines begin.
  await page.tap(row('codex:route'));
  await shown(page);
  const { left, right, y } = await boxOf(page, '.right');
  const edge = along > 0 ? left + 6 : right - 6;
  await page.finger([[edge, y], [edge + 60 * along, y]], { hold: 150 });
  same(await has(page, '.right:not(.leaving)'), true, 'let go too early');
  await page.finger([[edge, y], [edge + 250 * along, y]], { hold: 150 });
  await gone(page);
  same(await page.run(() => document.querySelector('.left').getAttribute('style') || ''), '', 'the list is as before');
  finish(page);
}

async function menus() {
  const page = await start({});
  const { x, y } = await boxOf(page, row('claude-code:home'));
  const names = () => page.run(() => [...document.querySelectorAll('.menu button > span:first-of-type')].map((one) => one.innerText));
  await page.finger([[x, y]], { hold: 700 });
  const all = ['No reply needed', 'Mark as read', 'Pin', 'Open in Claude', 'Rename'];
  same([await names(), await has(page, '.right')], [all, false], 'a long press');
  same((await heard(page, 'haptic')).length, 1, 'one tap is felt');
  same((await heard(page, 'nav')).at(-1), { t: 'nav', view: 'home', depth: 0, modal: true });
  await page.run(() => window.scripted.host.tell({ t: 'back' }));
  same(await has(page, '.menu'), false, 'back closes it');
  await page.finger([[x, y]], { hold: 700 });
  await page.finger([[x, 700]]);
  same([await has(page, '.menu'), await has(page, '.right')], [false, false], 'a tap beside it closes it and does nothing else');

  await page.menu([x, y]);
  await choose(page, '.menu button', 'Rename');
  // The old name is selected, so that typing replaces it.
  await page.write('Opening hours');
  await page.keys('Enter');
  await waitFor(async () => !(await has(page, '.sheet')), 'the sheet to go');
  same(await page.run((name) => document.querySelector(`${name} .l1 b`).innerText, row('claude-code:home')), 'Opening hours');

  await page.menu([x, y]);
  await choose(page, '.menu button', 'Open in');
  await waitFor(() => has(page, '.toast'), 'a word about it');
  same(await page.run(() => document.querySelector('.toast').innerText.includes('Studio')), true);

  // Codex can be archived, and Claude Code cannot.
  await page.tap(tab('all'));
  await page.run((name) => document.querySelector(name).scrollIntoView({ block: 'center' }), row('codex:week'));
  const week = await boxOf(page, row('codex:week'));
  await page.menu([week.x, week.y]);
  same(await names(), ['Mark as read', 'Pin', 'Rename', 'Archive']);
  await choose(page, '.menu button', 'Archive');
  await waitFor(async () => !(await has(page, row('codex:week'))), 'the row to go');
  finish(page);
}

async function keys() {
  const page = await start({}, { width: 1180, touch: false });
  const focused = () => page.run(() => document.activeElement.dataset.key ?? document.activeElement.dataset.tab ?? document.activeElement.innerText);
  await page.run(() => document.querySelector('[data-tab=mine]').focus());
  await page.keys('ArrowRight');
  same([await focused(), await chosen(page)], ['working', 'working']);
  await page.keys('ArrowLeft', 'ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowDown');
  same([await chosen(page), await focused()], ['mine', 'desk/codex:route']);
  await page.keys('ArrowRight');
  same(await focused(), 'No reply needed', 'the menu of the row');
  await page.keys('ArrowDown');
  same(await focused(), 'Pin');
  await page.keys('Escape');
  same([await has(page, '.menu'), await focused()], [false, 'desk/codex:route'], 'Escape goes back to the row');
  await page.keys('Enter');
  await waitFor(() => page.run((name) => document.querySelector(name).ariaCurrent === 'true', row('codex:route')), 'the conversation beside it');

  await page.keys('Meta+k');
  await page.write('open');
  // "I can open" was said in the group, and the list does not show it.
  await waitFor(() => has(page, row('openclaw:group')), 'what the computer has found');
  await page.keys('Enter', 'Escape');
  same(await page.run(() => document.querySelector('.find input').value), '', 'the first Escape clears the words');
  same(await page.run(() => [...document.querySelectorAll('.list .line')].map((one) => one.innerText)), ['open'], 'what was searched for before');
  await page.keys('Escape');
  same([await has(page, '.find'), await has(page, '.tabs')], [false, true], 'the second one leaves');
  finish(page);
}

async function moves() {
  const page = await start({ calm: false });
  const seen = await page.run(async () => {
    const { source } = window.scripted;
    const moving = () => document.querySelectorAll('.gone').length;
    await source.ask('mark', { key: 'claude-code:home', what: 'put', at: 0 });
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    const during = [moving(), document.querySelector('.rowBox[data-id$="codex:route"]').getAnimations().length];
    await new Promise((done) => setTimeout(done, 500));
    return [...during, moving()];
  });
  same(seen, [1, 1, 0], 'one row leaves, the next moves up, and nothing stays behind');
  finish(page);
}

async function severalComputers() {
  let page = await start({ scene: 'two' });
  same(await title(page), '4 things need you', 'both computers count');
  same((await heard(page, 'badge')).at(-1)?.n, 4, 'the badge says the same');
  const projects = await page.run(() => [...document.querySelectorAll('.projects button')].map((one) => one.ariaLabel.replace(/, .*/, '')));
  same(projects.filter((name) => name.startsWith('Hillside')), ['Hillside Cafe'], 'one repository is one project');
  same(projects.filter((name) => name.startsWith('Bird')).sort(), ['Bird Map · Notebook', 'Bird Map · Studio'], 'two of one name');
  const where = (key) => page.run((name) => document.querySelector(`${name} .where`).innerText, row(key));
  same([await where('claude-code:deploy'), await where('codex:route')], ['Hillside Cafe · Notebook', 'Island Trip']);

  // One goes away. The title stays, and the line comes after a moment.
  const fall = (index) => page.run((at) => window.scripted.sources[at].fall(), index);
  await fall(1);
  same([await title(page), await has(page, '.offline')], ['4 things need you', false], 'at once nothing happens');
  await waitFor(() => has(page, '.offline'), 'the quiet line');
  same(await title(page), '4 things need you');
  same((await keysOf(page)).includes('notebook/claude-code:deploy'), true, 'its rows stay');
  await fall(0);
  same(await title(page), '4 things need you', 'at once nothing happens');
  await waitFor(() => has(page, 'h1.quiet'), 'the reason in place of the title');
  same((await keysOf(page)).length > 4, true, 'the list stays');
  page.close();

  // Long away: what waited there is one tap from here. Half a minute passes at once.
  page = await openPage({ width: 390, touch: true });
  await page.before(() => {
    const { setTimeout: wait } = window;
    const { now } = Date;
    Date.now = () => now() + (window.later ?? 0);
    window.setTimeout = (work, ms, ...rest) => wait(work, ms > 2_000 ? ms / 100 : ms, ...rest);
  });
  await page.load('phone-scripted', { kind: 'phone', language: 'en', calm: true, scene: 'two', away: ['notebook'] });
  await page.run(() => void (window.later = 30_000));
  await waitFor(() => page.run(() => document.querySelector('.offline')?.innerText === 'Notebook is not connected · 1'), 'the number of what waited');
  same(await title(page), '3 things need you');
  same((await heard(page, 'badge')).at(-1)?.n, 3);
  await page.tap('.offline');
  same(await keysOf(page), ['notebook/claude-code:deploy']);
  await page.tap('button.offline');
  same((await keysOf(page)).length > 3, true, 'and back');
  await page.tap('.tabs > .ib');
  await page.write('menu');
  await waitFor(() => page.run(() => document.querySelector('.offline')?.innerText === 'Not searched: Notebook'), 'what was not searched');
  finish(page);
}

async function plans() {
  const page = await start({ access: { rules: [{ source: 'desk', agent: 'claude-code', level: 'open' }] } });
  same(await title(page), '2 things need you', 'only what can be opened counts');
  await page.tap(tab('all'));
  same(await page.run(() => document.querySelectorAll('.locked').length), 7, 'the others are there');
  same((await page.inspect()).problems, []);
  await page.tap(row('codex:route'));
  same([await heard(page, 'pro'), await has(page, '.right')], [[{ t: 'pro', feature: 'conversation', key: 'desk/codex:route' }], false]);
  await page.set({ access: { full: true }, buys: true });
  await page.tap(row('codex:route'));
  await shown(page);
  finish(page);
}

async function others() {
  let page = await start({ scene: 'phone' });
  await page.tap(tab('all'));
  await page.tap(row('openclaw:main'));
  same([await heard(page, 'page'), await has(page, '.right')], [[{ t: 'page', page: { name: 'thread', key: 'gateway/openclaw:main' } }], false], 'the native page reads it');
  same(await page.run(() => window.scripted.sources[1].asked.filter((one) => one.startsWith('conv'))), [], 'nothing has started the Agent');
  page.close();

  page = await start({ scene: 'assistants' });
  same([await chosen(page), await page.run(() => document.querySelector('.list h3').innerText)], ['all', 'Pinned']);
  same((await keysOf(page))[0], 'desk/openclaw:main', 'the assistant is on top');
  finish(page);
}

/** Every language on the narrowest phone with large text, with everything open that can be. */
async function fitsOpen() {
  const languages = readdirSync(new URL('../../src/locales/', import.meta.url)).map((file) => file.replace('.json', ''));
  const page = await start({ scene: 'two', textScale: 1.6, can: { favorites: true } }, { width: 360 });
  const failures = [];
  const look = async (language, name) => {
    failures.push(...(await page.inspect()).problems.map((problem) => `${language} ${name}: ${problem}`));
    await page.shoot(`open-${language}-${name}`, true);
  };
  const close = () => page.keys('Escape');
  for (const language of languages) {
    await speak(page, language);
    await page.tap('.lefts');
    await look(language, 'quota');
    await close();
    await waitFor(async () => !(await has(page, '.sheet')), 'the sheet to go');
    await page.tap('.who');
    await look(language, 'agents');
    await close();
    await page.menu([180, (await boxOf(page, row('claude-code:home'))).y]);
    await look(language, 'menu');
    await close();
    const { x, y } = await boxOf(page, row('claude-code:home'));
    const along = await page.run(() => (document.documentElement.dir === 'rtl' ? -1 : 1));
    await page.finger([[x, y], [x - 160 * along, y]]);
    same(await has(page, '.swipe'), true, language);
    await look(language, 'swipe');
    await page.finger([[x - 60 * along, y], [x + 100 * along, y]]);
    await page.tap('.tabs > .ib');
    await page.write('zz');
    await look(language, 'search');
    await close();
    await close();
  }
  assert.deepEqual(failures, [], `${failures.length} problems`);
  finish(page);
  return languages.length;
}

runCheck('list', async () => {
  await keepsItsPlace();
  await filters();
  await swipes('en', 1);
  await swipes('ar', -1);
  await menus();
  await keys();
  await moves();
  await severalComputers();
  await plans();
  await others();
  const languages = await fitsOpen();
  return `${steps} steps with fingers, mouse and keys; sheets, menus and search fit in ${languages} languages`;
});
