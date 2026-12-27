import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { openPage, runCheck, speak, taken, waitFor } from './page.mjs';

const LANGUAGES = ['en', 'zh-Hans', 'ar', 'th', 'de'];
const SCALES = [1, 1.3, 2];
/** `panes` is what each text scale leaves room for. */
const DEVICES = [
  { width: 360, kind: 'phone', touch: true, panes: [1, 1, 1] },
  { width: 390, kind: 'phone', touch: true, panes: [1, 1, 1], insets: { top: 47, bottom: 34 } },
  { width: 820, kind: 'phone', touch: true, panes: [1, 1, 1] },
  { width: 1180, kind: 'phone', touch: true, panes: [2, 2, 1] },
  { width: 1440, kind: 'web', touch: false, panes: [2, 2, 2] },
];

const tab = (at) => `[role=tab]:nth-of-type(${at})`;

/** Taps a row of the list on screen and waits for its conversation. */
async function open(page, key) {
  await page.run((name) => document.querySelector(name).click(), `.row[data-key$="${key}"]`);
  await waitFor(() => page.run((wanted) =>
    document.querySelector('.right h2')?.textContent === document.querySelector(`[data-key$="${wanted}"] .l1 b`).textContent
      && document.querySelector('.right .bubble') !== null, key), 'the conversation');
  await page.settle();
}

/** Goes back to the list, where one lies above the other. */
async function leave(page) {
  await page.run(() => document.querySelector('.right .ib').click());
  await waitFor(() => page.run(() => document.querySelector('.right') === null), 'the list');
}

/** The look at every text finds what it is there to find. */
async function notices() {
  const page = await openPage({ width: 390, touch: true });
  await page.load('phone-scripted', { kind: 'phone', language: 'en', calm: true });
  assert.deepEqual((await page.inspect()).problems, []);
  for (const [rule, problem] of [
    ['.home h1 { height: 10px; min-height: 0; overflow: hidden }', /is cut off by h1/],
    ['.tabs [role=tab] { width: 20px }', /runs out of/],
    ['.l1 time { margin-inline-end: -60px }', /runs out of/],
    ['.thumb { margin-inline-start: 30px }', /px away from its tab/],
    ['.tabs [role=tablist] { flex-wrap: nowrap; overflow-x: auto } .tabs [role=tab] { padding: 0 60px }', /the tab ".+" is \d+ px out of sight/],
  ]) {
    await page.run((css) => document.head.append(Object.assign(document.createElement('style'), { id: 'broken', textContent: css })), rule);
    assert.match((await page.inspect()).problems.join('\n'), problem, rule);
    await page.run(() => document.getElementById('broken').remove());
  }
  await open(page, 'claude-code:home');
  await page.run(() => {
    const title = document.querySelector('.ttl h2');
    title.textContent = 'A title that takes many lines to fit '.repeat(5);
    Object.assign(title.style, { display: '-webkit-box', webkitLineClamp: '2', webkitBoxOrient: 'vertical', whiteSpace: 'normal' });
  });
  assert.deepEqual((await page.inspect()).problems, []);
  await page.run(() => { document.querySelector('.ttl h2').style.height = '1.5em'; });
  assert.match((await page.inspect()).problems.join('\n'), /is cut off above or below/);
  assert.deepEqual(taken(), { foreign: [], complaints: [] });
  page.close();
}

/** Every size, language, scheme and text scale: the list, a conversation, and once per size the other lists and kinds. */
async function fits() {
  const seen = { screens: 0, texts: 0 };
  const failures = [];
  for (const { width, kind, touch, panes, insets = {} } of DEVICES) {
    const page = await openPage({ width, touch });
    const look = async (name, like = false) => {
      const { texts, problems } = await page.inspect();
      if (texts < 8) problems.push(`only ${texts} texts were found`);
      seen.screens += 1;
      seen.texts += texts;
      failures.push(...problems.map((problem) => `${name}: ${problem}`));
      await page.shoot(name, like && !problems.length);
    };
    for (const language of LANGUAGES) {
      await page.load('phone-scripted', { kind, language, insets, calm: true });
      for (const [index, textScale] of SCALES.entries()) {
        const beside = panes[index] === 2;
        const conversation = async (key, name, like) => {
          await open(page, key);
          await look(`${name}-${key.split(':')[1]}`, like);
          if (!beside) await leave(page);
        };
        for (const scheme of ['light', 'dark']) {
          await page.set({ textScale, scheme });
          const name = [width, language, textScale, scheme].join('-');
          const root = await page.run(() => {
            const { dataset, dir, lang } = document.documentElement;
            return { ...dataset, dir, lang, rem: parseFloat(getComputedStyle(document.documentElement).fontSize) };
          });
          assert.deepEqual(root, {
            theme: scheme, calm: '', pointer: touch ? 'coarse' : 'fine', layout: beside ? 'wide' : 'narrow',
            dir: language === 'ar' ? 'rtl' : 'ltr', lang: language, rem: root.rem,
          }, name);
          assert.ok(Math.abs(root.rem - 17 * textScale) < 0.1, `${name}: 1rem is ${root.rem}px`);
          await look(`${name}-mine`);
          await conversation('claude-code:home', name);
          // Colors change no width.
          if (scheme === 'dark') continue;
          await page.tap(tab(2));
          await look(`${name}-working`, true);
          await conversation('claude-code:notes', name, true);
          await page.tap(tab(3));
          await look(`${name}-all`, true);
          await conversation('openclaw:group', name, true);
          await page.tap(tab(1));
        }
      }
    }
    page.close();
  }
  assert.deepEqual(failures, [], `${failures.length} problems`);
  assert.deepEqual(taken(), { foreign: [], complaints: [] });
  return seen;
}

/** The words of this page in every language it has, on the narrowest list of each kind and with large text. */
async function speaksAll() {
  const languages = readdirSync(new URL('../../src/locales/', import.meta.url)).map((file) => file.replace('.json', ''));
  assert.ok(languages.length > LANGUAGES.length, `only ${languages.length} languages were found`);
  const failures = [];
  for (const { width, kind, touch } of [
    { width: 360, kind: 'phone', touch: true }, { width: 390, kind: 'phone', touch: true }, { width: 760, kind: 'web', touch: false },
  ]) {
    const page = await openPage({ width, touch });
    await page.load('phone-scripted', { kind, language: 'en', calm: true });
    for (const textScale of [1.3, 1.6]) {
      await page.set({ textScale });
      for (const language of languages) {
        await speak(page, language);
        const { problems } = await page.inspect();
        const name = [width, language, textScale, 'words'].join('-');
        failures.push(...problems.map((problem) => `${name}: ${problem}`));
        await page.shoot(name, !problems.length);
      }
    }
    page.close();
  }
  assert.deepEqual(failures, [], `${failures.length} problems`);
  assert.deepEqual(taken(), { foreign: [], complaints: [] });
  return languages.length;
}

/** What a computer sends arrives on screen, and what people and Agents write keeps its own direction. */
async function hears() {
  const KEY = 'claude-code:home';
  const page = await openPage({ width: 390, touch: true });
  await page.load('phone-scripted', { kind: 'phone', language: 'en', calm: true });
  // English people and Agents on an Arabic page.
  await speak(page, 'ar');
  const turned = async (least) => {
    const found = await page.run(() => [...document.querySelectorAll('.l1 b, .l2, .ttl h2, .bubble, .words, .guest small')]
      .map((one) => ({ text: one.innerText.slice(0, 30), direction: getComputedStyle(one).direction })));
    assert.ok(found.length >= least, `only ${found.length} texts from outside`);
    assert.deepEqual(found.filter(({ direction }) => direction !== 'ltr'), [], 'the page turned English around');
    assert.equal(await page.run(() => getComputedStyle(document.querySelector('h1')).direction), 'rtl');
  };
  await page.tap(tab(3));
  await open(page, 'openclaw:group');
  await turned(26);
  await leave(page);

  await open(page, KEY);
  const now = () => page.run(() => ({
    turns: document.querySelectorAll('.turn').length,
    asked: [...document.querySelectorAll('.bubble')].at(-1).innerText,
    answered: document.querySelector('.turn:last-of-type .words')?.innerText,
    growing: document.querySelector('.inner > .them .words')?.innerText ?? '',
    works: document.querySelector('.doing') !== null,
  }));
  const { turns } = await now();
  await page.run((key) => window.scripted.source.ask('send', { key, text: 'Add the line', nonce: 'n1' }), KEY);
  await waitFor(async () => (await now()).works, 'the Agent to begin');
  assert.deepEqual(await now(), { turns: turns + 1, asked: 'Add the line', answered: undefined, growing: '', works: true });
  const grown = new Set();
  await waitFor(async () => {
    const { growing, works } = await now();
    if (growing && !grown.size) await turned(28);
    if (growing) grown.add(growing);
    return !works;
  }, 'the answer');
  assert.ok(grown.size > 2, `the text was seen ${grown.size} times while it grew`);
  const { answered, ...rest } = await now();
  assert.deepEqual(rest, { turns: turns + 1, asked: 'Add the line', growing: '', works: false });
  assert.ok([...grown].every((part) => answered.startsWith(part.trim())), 'the answer is not what grew');

  // `touch` says only that something changed, so the page reads again.
  await page.run(() => {
    const { source } = window.scripted;
    const { ask } = source;
    source.ask = async (name, params) => {
      const conv = await ask(name, params);
      return name === 'conv' ? { ...conv, turns: conv.turns.slice(0, 1) } : conv;
    };
  });
  await page.tell({ t: 'touch', key: KEY });
  assert.equal((await now()).turns, 1);
  await leave(page);

  const line = () => page.run((key) => document.querySelector(`[data-key$="${key}"] .l2`)?.innerText, KEY);
  assert.ok((await line()).startsWith(answered.slice(0, 20)), 'the row does not say what came back');
  await page.tap(tab(1));
  assert.ok(await line());
  await page.run((key) => window.scripted.source.ask('mark', { key, what: 'put', at: 0 }), KEY);
  await page.settle();
  assert.equal(await line(), undefined, 'a row that was put away is still there');
  assert.deepEqual(taken(), { foreign: [], complaints: [] });
  page.close();
}

/** Text from outside stays text, and what this page does not know neither stops nor widens it. */
async function survives() {
  for (const target of ['phone-scripted', 'web-scripted']) {
    const page = await openPage({ width: 390, touch: true });
    await page.load(target, { kind: 'phone', language: 'en', scene: 'strange', calm: true });
    await page.run(() => window.scripted.source.tell({ t: 'someday', what: 1 }));
    const rows = await page.run(() => document.querySelectorAll('.row').length);
    assert.ok(rows >= 4, `${rows} rows`);
    for (let index = 0; index < rows; index += 1) {
      const list = await page.inspect();
      assert.deepEqual(list.problems, [], target);
      await page.run((at) => document.querySelectorAll('.row')[at].click(), index);
      await waitFor(() => page.run(() => document.querySelector('.right .words') !== null), 'the conversation');
      await page.settle();
      assert.deepEqual((await page.inspect()).problems, [], target);
      await page.run(() => document.querySelector('.right .ib').click());
      await waitFor(() => page.run(() => document.querySelector('.right') === null), 'the list');
    }
    assert.equal(await page.run(() => document.title), 'Clawket');
    assert.equal(await page.run(() => document.querySelectorAll('.home script, .home b b, .home img[src=x]').length), 0);
    assert.deepEqual(taken(), { foreign: [], complaints: [] });
    page.close();
  }
}

runCheck('home', async () => {
  await notices();
  const { screens, texts } = await fits();
  const languages = await speaksAll();
  await hears();
  await survives();
  return `${texts} texts on ${screens} screens fit, the list in all ${languages} languages; what a computer sends is drawn`;
});
