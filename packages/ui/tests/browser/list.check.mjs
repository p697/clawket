// What the user does with the list: with a finger, a mouse and keys, in both reading directions.
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { runCheck, speak, waitFor } from './page.mjs';
import { boxOf, choose, chosen, finish, gone, has, heard, keysOf, row, same, shown, start, stepsDone, tab, TABS, title } from './steps.mjs';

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
    const began = Date.now();
    const seen = new Set();
    await waitFor(async () => {
      await page.run(() => document.querySelector('.list').scrollBy(0, 1e6));
      await page.settle();
      const rows = (await keysOf(page)).length;
      const [left, more] = await page.run(() => {
        const { clientHeight, scrollHeight, scrollTop } = document.querySelector('.list');
        const button = document.querySelector('.list > button.offline');
        return [Math.round(scrollHeight - scrollTop - clientHeight), button ? (button.disabled ? 'busy' : 'more') : 'end'];
      });
      seen.add(`${rows} rows, ${left} px left, ${more}, ${Math.round((Date.now() - began) / 1000)} s`);
      return rows >= count;
    }, `${count} rows`).catch((error) => {
      throw new Error(`${error.message}: ${[...seen].join('; ')}`);
    });
    return new Set(await keysOf(page)).size;
  };
  same(await reached(163), 163, 'rows are missing');
  same(await has(page, '.list > button.offline'), false, 'there is nothing older');
  // After a gap the computer gives only its window again. The older ones come from the first one on.
  await page.run(() => (window.scripted.source.fall(), window.scripted.source.rise()));
  await reached(128);
  await page.run(() => (window.scripted.source.fall(), window.scripted.source.rise()));
  // It stands at the end already, so nothing scrolls until the user goes on.
  await page.tap('.list > button.offline');
  same([await reached(163), await has(page, '.list > button.offline')], [163, false], 'no page is missing');
  await page.run(() => window.scripted.host.tell({ t: 'top' }));
  same(await top(), 0);
  finish(page);
}

/** More than the list draws at once. */
async function marksAll() {
  const page = await start({ scene: 'long' });
  await page.run(() => {
    const { source } = window.scripted;
    for (let index = 0; index < 80; index += 1) {
      const { item } = source.read(`claude-code:more-${index}`);
      source.tell({ t: 'item', item: { ...item, state: 'done', unread: true, at: Date.now() - index * 1_000 } });
    }
  });
  await page.settle();
  same((await keysOf(page)).length, 60, 'not all are drawn');
  await choose(page, '.list h3 button', 'Mark all read');
  const marked = await page.run(() => window.scripted.source.asked.filter((one) => one.startsWith('mark claude-code:more-')).length);
  same([marked, await has(page, '.row.fresh[data-key*=more]')], [80, false], 'all of them');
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

  // Nothing begins below a menu or a sheet, also when the focus is nowhere.
  const lost = () => page.run(() => document.activeElement.blur());
  const { x, y } = await boxOf(page, row('claude-code:home'));
  await page.menu([x, y]);
  await lost();
  await page.keys('Meta+k');
  same([await has(page, '.menu'), await has(page, '.find')], [true, false], 'a menu');
  await choose(page, '.menu button', 'Rename');
  await lost();
  await page.keys('Meta+k');
  same([await has(page, '.sheet'), await has(page, '.find')], [true, false], 'a sheet');
  await page.keys('Escape');
  await waitFor(async () => !(await has(page, '.sheet')), 'the sheet to go');
  finish(page);
}

/** What was found is as it is now, not as it was when the computer answered. */
async function finds() {
  let page = await start({}, { width: 1180, touch: false });
  const where = (key) => page.run((name) => document.querySelector(`${name} .where`).innerText, row(key));
  const pin = async (key) => {
    const { x, y } = await boxOf(page, row(key));
    await page.menu([x, y]);
    await choose(page, '.menu button', 'Pin');
    await waitFor(async () => (await where(key)).endsWith('Pinned'), 'the pin');
  };
  await page.keys('Meta+k');
  await page.write('open');
  await waitFor(() => has(page, row('openclaw:group')), 'what the computer has found');
  const line = () => page.run((name) => document.querySelector(`${name} .l2`).innerText, row('openclaw:group'));
  const found = await line();
  await page.run(() => window.scripted.source.tell({ t: 'item', item: { ...window.scripted.source.read('openclaw:group').item, unread: true, state: 'run' } }));
  await page.settle();
  same([await has(page, `${row('openclaw:group')}.fresh`), await has(page, `${row('openclaw:group')} .tRun`), await line()], [true, true, found], 'it has begun to work');
  await pin('openclaw:group');
  same(await line(), found, 'the words it was found by stay');
  page.close();

  // One from before the window. Nothing but another answer says what became of it.
  page = await start({ scene: 'long' }, { width: 1180, touch: false });
  await page.run(() => window.scripted.source.ask('rename', { key: 'claude-code:more-120', title: 'Lighthouse' }));
  await page.keys('Meta+k');
  await page.write('lighthouse');
  await waitFor(() => has(page, row('claude-code:more-120')), 'an older one');
  await pin('claude-code:more-120');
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
  await marksAll();
  await filters();
  await swipes('en', 1);
  await swipes('ar', -1);
  await menus();
  await keys();
  await finds();
  await moves();
  const languages = await fitsOpen();
  return `${stepsDone()} steps with fingers, mouse and keys; sheets, menus and search fit in ${languages} languages`;
});
