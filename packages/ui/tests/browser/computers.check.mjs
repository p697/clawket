// One or several computers: which one says what, what is left when one goes, and what the plan or the shell keeps closed.
import { openPage, runCheck, waitFor } from './page.mjs';
import { chosen, finish, has, heard, keysOf, row, same, shown, start, stepsDone, tab, title } from './steps.mjs';

/** Every quiet line on the page. */
const offline = (page) => page.run(() => [...document.querySelectorAll('.offline')].map((one) => one.innerText));

/** A page on which half a minute passes at once, with `later`. */
async function startFast(options) {
  const page = await openPage({ width: 390, touch: true });
  await page.before(() => {
    const { setTimeout: wait } = window;
    const { now } = Date;
    Date.now = () => now() + (window.later ?? 0);
    window.setTimeout = (work, ms, ...rest) => wait(work, ms > 2_000 ? ms / 100 : ms, ...rest);
  });
  await page.load('phone-scripted', { kind: 'phone', language: 'en', calm: true, ...options });
  return page;
}
const later = (page) => page.run(() => void (window.later = (window.later ?? 0) + 30_000));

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
  page = await startFast({ scene: 'two', away: ['notebook'] });
  await later(page);
  await waitFor(() => page.run(() => document.querySelector('.offline')?.innerText === 'Notebook is not connected · 1'), 'the number of what waited');
  same(await title(page), '3 things need you');
  same((await heard(page, 'badge')).at(-1)?.n, 3);
  await page.tap('.offline');
  same(await keysOf(page), ['notebook/claude-code:deploy']);
  await page.tap('button.offline');
  same((await keysOf(page)).length > 3, true, 'and back');

  // The other lists say it too. Only All still has rows from there, and says from when they are.
  await page.tap(tab('working'));
  same(await offline(page), ['Notebook is not connected']);
  await page.tap(tab('all'));
  same((await offline(page)).map((words) => words.replace(/ As of .*\d.*/, ' As of')), ['Notebook is not connected · As of']);
  await page.shoot('away-all', true);
  await page.tap(tab('mine'));
  await page.tap('.tabs > .ib');
  await page.write('menu');
  await waitFor(() => page.run(() => document.querySelector('.offline')?.innerText === 'Not searched: Notebook'), 'what was not searched');
  finish(page);
}

/** Only what waits on a computer that is gone is left. The user has not dealt with it. */
async function lastOneAway() {
  const page = await startFast({ scene: 'two' });
  const isGlad = () => page.run(() => document.querySelector('.cat').classList.contains('glad'));
  const answer = (computer, ...names) => page.run((at, all) => all.forEach((key) => void window.scripted.sources[at].ask('mark', { key, what: 'put', at: 0 })), computer, names);
  await answer(0, 'claude-code:home', 'codex:route', 'codex:map');
  await waitFor(async () => (await title(page)) === '1 thing needs you', 'the last one');
  // Nothing else is left in the list.
  for (const key of await keysOf(page)) {
    if (!key.endsWith(':deploy')) await page.run((id, inner) => window.scripted.sources.find((one) => one.id === id).tell({ t: 'gone', key: inner, why: 'removed' }), ...key.split('/'));
  }
  same(await keysOf(page), ['notebook/claude-code:deploy']);
  await page.run(() => window.scripted.sources[1].fall());
  await later(page);
  await waitFor(async () => (await title(page)) === 'Nothing needs you', 'that nobody counts it any more');
  same([await isGlad(), await keysOf(page), await has(page, '.empty p')], [false, [], false], 'there is nothing to be glad about');
  await waitFor(async () => (await offline(page))[0] === 'Notebook is not connected · 1', 'where it waits');
  await page.shoot('away-last', true);

  await page.run(() => window.scripted.sources[1].rise());
  await waitFor(async () => (await title(page)) === '1 thing needs you', 'it is back');
  await answer(1, 'claude-code:deploy');
  await waitFor(isGlad, 'the cat to be glad');
  finish(page);
}

/** The only computer goes, for every reason there is. What was read stays, and says from when it is. */
async function reasons() {
  const page = await startFast({ from: 'connection' });
  await page.tap(tab('all'));
  const count = (await keysOf(page)).length;
  const why = ['starting', 'away', 'net', 'old-app', 'old-computer', 'removed', 'paused', 'needs-you', 'unwatched'];
  for (const reason of why) {
    await page.run((one) => window.scripted.source.fall(one), reason);
    await later(page);
    await waitFor(async () => (await has(page, 'h1.quiet')) && (await offline(page)).length === 1, reason);
    if (reason === 'needs-you') {
      same(await page.run(() => document.querySelector('h1.quiet').textContent), 'Check your connection settings');
    }
    same([(await keysOf(page)).length, /^As of .*\d/.test((await offline(page))[0])], [count, true], reason);
    await page.run(() => window.scripted.source.rise());
    await waitFor(async () => !(await has(page, 'h1.quiet')), 'it is back');
  }
  finish(page);
}

async function plans() {
  let page = await start({ access: { rules: [{ source: 'desk', agent: 'claude-code', level: 'open' }] } });
  same(await title(page), '2 things need you', 'only what can be opened counts');
  await page.tap(tab('all'));
  same(await page.run(() => document.querySelectorAll('.locked').length), 7, 'the others are there');
  same((await page.inspect()).problems, []);
  await page.tap(row('codex:route'));
  await page.tap('.freeChoice .pill');
  same([await heard(page, 'pro'), await has(page, '.right')], [[{ t: 'pro', feature: 'conversation', key: 'desk/codex:route' }], false]);
  await page.set({ access: { full: true }, buys: true });
  await page.tap(row('codex:route'));
  await shown(page);
  page.close();

  // What was just bought opens where it would have opened before.
  page = await start({ scene: 'phone', access: { rules: [{ source: 'desk', agent: 'codex', level: 'open' }] }, buys: true });
  await page.tap(tab('all'));
  await page.tap(row('openclaw:main'));
  await page.set({ access: { full: true } });
  same((await heard(page, 'page')).at(-1), { t: 'page', page: { name: 'thread', key: 'gateway/openclaw:main' } }, 'the native page reads it');
  same([await has(page, '.right'), await page.run(() => window.scripted.sources[1].asked.filter((one) => one.startsWith('conv')))], [false, []]);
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
  same([await chosen(page), await page.run(() => document.querySelector('.list h3').innerText)], ['all', 'Assistants']);
  same((await keysOf(page))[0], 'desk/openclaw:main', 'the assistant is on top');
  finish(page);
}

runCheck('computers', async () => {
  await severalComputers();
  await lastOneAway();
  await reasons();
  await plans();
  await others();
  return `${stepsDone()} steps with one and two computers, with a reason for each to be away`;
});
