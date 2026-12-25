import assert from 'node:assert/strict';
import { openPage, runCheck, taken, waitFor } from './page.mjs';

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

/** The product page starts alone, words itself and reaches nobody, from a file and from a server. */
async function starts() {
  for (const target of ['phone', 'web']) {
    const page = await openPage({ width: 390 });
    await page.load(target);
    const { lang, title, text } = await page.run(() => ({
      lang: document.documentElement.lang, title: document.querySelector('h1').innerText, text: document.body.innerText,
    }));
    assert.ok(lang && title, `${target}: no words`);
    assert.doesNotMatch(text, /\b(?:home|parts|conv)\.[a-z]/, `${target}: a code is on screen`);
    assert.deepEqual(taken(), { foreign: [], complaints: [] }, target);
    // The policy stops a request before it leaves the page, so the session never sees it.
    const got = await page.run(() => fetch('https://example.invalid/').then(() => 'answered', () => 'refused'));
    const { foreign, complaints } = taken();
    assert.equal(got, 'refused');
    assert.deepEqual(foreign, [], `${target}: the policy let a request out`);
    assert.match(complaints.join(), /Content Security Policy/);
    page.close();
  }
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
  ]) {
    await page.run((css) => document.head.append(Object.assign(document.createElement('style'), { id: 'broken', textContent: css })), rule);
    assert.match((await page.inspect()).problems.join('\n'), problem, rule);
    await page.run(() => document.getElementById('broken').remove());
  }
  assert.deepEqual(taken(), { foreign: [], complaints: [] });
  page.close();
}

/** Every size, language, scheme and text scale: the list, and a conversation. */
async function fits() {
  const seen = { screens: 0, texts: 0 };
  const failures = [];
  for (const { width, kind, touch, panes, insets = {} } of DEVICES) {
    const page = await openPage({ width, touch });
    const look = async (name) => {
      const { texts, problems } = await page.inspect();
      if (texts < 8) problems.push(`only ${texts} texts were found`);
      seen.screens += 1;
      seen.texts += texts;
      failures.push(...problems.map((problem) => `${name}: ${problem}`));
      await page.shoot(name);
    };
    for (const language of LANGUAGES) {
      await page.load('phone-scripted', { kind, language, insets, calm: true });
      for (const [index, textScale] of SCALES.entries()) {
        for (const scheme of ['light', 'dark']) {
          await page.set({ textScale, scheme });
          const name = [width, language, textScale, scheme].join('-');
          const root = await page.run(() => {
            const { dataset, dir, lang } = document.documentElement;
            return { ...dataset, dir, lang, rem: parseFloat(getComputedStyle(document.documentElement).fontSize) };
          });
          assert.deepEqual(root, {
            theme: scheme, calm: '', pointer: touch ? 'coarse' : 'fine', layout: panes[index] === 2 ? 'wide' : 'narrow',
            dir: language === 'ar' ? 'rtl' : 'ltr', lang: language, rem: root.rem,
          }, name);
          assert.ok(Math.abs(root.rem - 17 * textScale) < 0.1, `${name}: 1rem is ${root.rem}px`);
          await look(`${name}-home`);
          if (panes[index] === 2) continue;
          await page.run(() => document.querySelector('.row').click());
          await waitFor(() => page.run(() => document.querySelector('.right .bubble') !== null), 'the conversation');
          await page.settle();
          await look(`${name}-conversation`);
          await page.run(() => document.querySelector('.right .ib').click());
          await waitFor(() => page.run(() => document.querySelector('.right') === null), 'the list');
        }
      }
    }
    page.close();
  }
  assert.deepEqual(failures, [], `${failures.length} problems`);
  assert.deepEqual(taken(), { foreign: [], complaints: [] });
  return seen;
}

/** Arabic is drawn from the right, and what a shell changes arrives without a new start. */
async function follows() {
  const page = await openPage({ width: 390, touch: true });
  await page.load('phone-scripted', { kind: 'phone', language: 'en' });
  const title = () => page.run(() => document.querySelector('h1').innerText);
  const faceLeads = () => page.run(() => {
    const { left } = document.querySelector('.row .face').getBoundingClientRect();
    return left < document.querySelector('.row .rowText').getBoundingClientRect().left;
  });
  const english = await title();
  assert.equal(await faceLeads(), true);
  await page.set({ language: 'ar' });
  await waitFor(() => page.run(() => document.documentElement.dir === 'rtl'), 'Arabic');
  assert.notEqual(await title(), english);
  assert.equal(await faceLeads(), false);
  await page.run(() => document.querySelector('.row').click());
  const back = await page.run(() => new DOMMatrix(getComputedStyle(document.querySelector('.right .ib svg')).transform).a);
  assert.equal(back, -1, 'the arrow back points the wrong way');

  const height = () => page.run(() => document.querySelector('.app').getBoundingClientRect().height);
  const full = await height();
  await page.set({ insets: { keyboard: 300 } });
  assert.equal(await height(), full - 300, 'the page is under the keyboard');
  await page.set({ insets: { keyboard: 0 } });
  await page.run(() => window.scripted.host.tell({ t: 'back' }));
  await waitFor(() => page.run(() => document.querySelector('.right') === null), 'the way back');

  await page.set({ calm: true });
  const moving = await page.run(() => document.getAnimations().filter((one) => one.playState === 'running').length);
  assert.equal(moving, 0, 'something still moves');
  assert.deepEqual(taken(), { foreign: [], complaints: [] });
  page.close();
}

/** A window dragged narrower goes from two panes to one, and keeps what was open. */
async function narrows() {
  const page = await openPage({ width: 1440 });
  await page.load('web-scripted', { language: 'en', calm: true });
  const look = () => page.run(() => ({
    layout: document.documentElement.dataset.layout,
    list: document.querySelector('.home').checkVisibility({ visibilityProperty: true }),
    title: document.querySelector('.ttl h2')?.innerText,
    back: document.querySelector('.conv .ib') !== null,
  }));
  const wide = await look();
  assert.deepEqual({ ...wide, title: '' }, { layout: 'wide', list: true, title: '', back: false });
  await page.resize(759);
  assert.deepEqual(await look(), { layout: 'narrow', list: false, title: wide.title, back: true });
  await page.resize(760);
  assert.deepEqual(await look(), wide);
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
  await starts();
  await notices();
  const { screens, texts } = await fits();
  await follows();
  await narrows();
  await survives();
  return `the page starts from a file and a server without another request; ${texts} texts on ${screens} screens fit`;
});
