// What every page stands on: how it starts, what it asks a source for, and what a shell may change while it runs.
import assert from 'node:assert/strict';
import { openPage, runCheck, speak, taken, waitFor } from './page.mjs';

const PHONE = { kind: 'phone', language: 'en', calm: true };
const tab = (at) => `[role=tab]:nth-of-type(${at})`;
const row = (key) => `.row[data-key$="${key}"]`;

const title = (page) => page.run(() => document.querySelector('.ttl h2')?.innerText);
const quiet = () => assert.deepEqual(taken(), { foreign: [], complaints: [] });

/** The product page starts alone, words itself and reaches nobody, from a file and from a server. */
async function starts() {
  for (const target of ['phone', 'web']) {
    const page = await openPage({ width: 390 });
    await page.load(target);
    const { lang, title: heading, text } = await page.run(() => ({
      lang: document.documentElement.lang, title: document.querySelector('h1').innerText, text: document.body.innerText,
    }));
    assert.ok(lang && heading, `${target}: no words`);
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

/** The first frame with a list has its words and no picture, and the pictures move nothing when they come. */
async function wordsFirst() {
  for (const width of [390, 1180]) {
    const page = await openPage({ width, touch: true });
    await page.before(() => {
      const frames = (window.frames_ = []);
      const look = () => {
        const rows = [...document.querySelectorAll('.row')];
        if (rows.length) {
          frames.push({
            words: rows.every((one) => one.innerText.trim()),
            pictures: document.querySelectorAll('img, .ib svg > *').length,
            boxes: rows.flatMap((one) => ['.face', '.rowText'].map((part) => {
              const { x, y, width: wide, height } = one.querySelector(part).getBoundingClientRect();
              return [x, y, wide, height].map(Math.round).join();
            })),
          });
        }
        if (frames.length < 12) requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
    await page.load('phone-scripted', PHONE);
    await waitFor(() => page.run(() => window.frames_.length === 12), 'twelve frames');
    const frames = await page.run(() => window.frames_);
    assert.deepEqual([frames[0].words, frames[0].pictures], [true, 0], `${width}: the first frame waits for pictures`);
    assert.ok(frames.at(-1).pictures > 4, `${width}: only ${frames.at(-1).pictures} pictures came`);
    for (const { boxes } of frames) assert.deepEqual(boxes, frames[0].boxes, `${width}: the pictures moved the list`);
    quiet();
    page.close();
  }
}

/** Nothing stands under a notch, a rounded corner or the line at the bottom. */
async function staysClear() {
  const insets = { top: 47, bottom: 34, left: 21, right: 13 };
  for (const width of [390, 1180]) {
    const page = await openPage({ width, touch: true });
    for (const language of ['en', 'ar']) {
      await page.load('phone-scripted', { ...PHONE, language, insets, textScale: 1.2 });
      const name = `${width} ${language}`;
      const clear = async (heading, box, last) => {
        const found = await page.run((...names) => {
          const [first, scroller] = names.slice(0, 2).map((one) => document.querySelector(one));
          scroller.scrollTop = scroller.scrollHeight;
          return {
            top: first.getBoundingClientRect().top, scrolled: scroller.scrollTop,
            bottom: innerHeight - [...scroller.querySelectorAll(names[2])].at(-1).getBoundingClientRect().bottom,
          };
        }, heading, box, last);
        assert.ok(found.scrolled > 0, `${name}: ${box} is too short to tell`);
        assert.ok(found.top >= insets.top, `${name}: ${heading} is ${found.top} px below the edge`);
        assert.ok(found.bottom >= insets.bottom, `${name}: the end of ${box} is ${found.bottom} px above the edge`);
      };
      await page.tap(tab(3));
      await clear('h1', '.list', '.row');
      await page.tap(row('claude-code:home'));
      await waitFor(() => page.run(() => document.querySelector('.right .words') !== null), 'the conversation');
      await clear('.ttl h2', '.scroll', '.words, .after');
      const { left, right } = await page.run(() => document.querySelector('.app').getBoundingClientRect().toJSON());
      assert.deepEqual([left, width - right], [insets.left, insets.right], name);
    }
    quiet();
    page.close();
  }
}

/**
 * On a 3.x connection reading a conversation starts the Agent on the computer, which only the user may do.
 * The page opens one by itself where that reads a file, and otherwise waits for a tap.
 */
async function asksOnlyForATap() {
  const page = await openPage({ width: 1180, touch: true });
  const asked = () => page.run(() => window.scripted.source.asked);
  const [chosen, other] = ['claude-code:deploy', 'codex:route'];
  /** Everything but a tap: another language, the device turned twice, a new connection, news of a conversation. */
  const life = async () => {
    for (const language of ['de', 'en']) await speak(page, language);
    for (const width of [800, 1180]) await page.resize(width);
    await page.run(() => window.scripted.source.start());
    await page.tell({ t: 'touch', key: other });
  };

  await page.load('phone-scripted', { ...PHONE, from: 'link' });
  // What it reads ahead comes a moment later, and only where that is a file.
  assert.deepEqual((await asked()).filter((one) => !one.startsWith('ahead ')), ['conv claude-code:home', 'mark claude-code:home']);
  assert.ok(await title(page), 'nothing stands beside the list');

  await page.load('phone-scripted', { ...PHONE, from: 'connection' });
  assert.equal(await page.run(() => document.querySelector('.right > .empty') !== null), true);
  await life();
  assert.deepEqual(await asked(), [], 'the page read a conversation nobody opened');

  // Left for another one, a conversation is not read again either.
  await page.tap(row(other));
  await page.tap(row(chosen));
  const opened = await title(page);
  assert.ok(opened);
  await life();
  await page.run(() => window.scripted.host.tell({ t: 'back' }));
  await page.settle();
  assert.equal(await title(page), opened, 'the way back took the conversation from beside the list');
  assert.deepEqual(await asked(), [`conv ${other}`, `conv ${chosen}`]);
  await page.tell({ t: 'touch', key: chosen });
  assert.deepEqual(await asked(), [`conv ${other}`, `conv ${chosen}`, `conv ${chosen}`]);

  // The conversation is gone after a new connection. The page neither takes another one nor stays empty.
  await page.run((key) => new Promise((done) => {
    const { source } = window.scripted;
    const off = source.on((event) => {
      if (event.t !== 'hello') return;
      off();
      setTimeout(() => done(source.tell({ ...event, items: event.items.filter((item) => item.key !== key) })));
    });
    source.start();
  }), chosen);
  await page.settle();
  assert.equal(await page.run(() => document.querySelector('.right > .empty') !== null), true);
  await page.resize(800);
  assert.equal(await page.run(() => document.querySelector('.home').checkVisibility({ visibilityProperty: true })), true);
  assert.equal((await asked()).length, 3);
  quiet();
  page.close();
}

/** Arabic is drawn from the right, and what a shell changes arrives without a new start. */
async function follows() {
  const page = await openPage({ width: 390, touch: true });
  await page.load('phone-scripted', { kind: 'phone', language: 'en' });
  const heading = () => page.run(() => document.querySelector('h1').innerText);
  const faceLeads = () => page.run(() => {
    const { left } = document.querySelector('.row .face').getBoundingClientRect();
    return left < document.querySelector('.row .rowText').getBoundingClientRect().left;
  });
  const english = await heading();
  assert.equal(await faceLeads(), true);
  const labels = () => page.run(() => [...document.querySelectorAll('.row .tAsk')].map(el => el.innerText));
  const before = await labels();
  assert.ok(before.length);
  await page.run(() => {
    const { host, source } = window.scripted;
    host.set({ language: 'fr' });
    source.tell({ t: 'item', item: source.read('claude-code:home').item });
  });
  await waitFor(() => page.run(() => document.documentElement.lang === 'fr'), 'French during a list update');
  await page.settle();
  const translated = await labels();
  assert.equal(translated.length, before.length);
  assert.ok(translated.every(label => label && !before.includes(label)), 'a row kept its English label');
  await speak(page, 'ar');
  assert.equal(await page.run(() => document.documentElement.dir), 'rtl');
  assert.notEqual(await heading(), english);
  assert.equal(await faceLeads(), false);
  await page.tap('.row');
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

  // Han characters differ by country, so the language decides the font.
  for (const [language, font] of [
    ['zh-Hans', 'PingFang SC'], ['zh-Hant', 'PingFang TC'], ['ja', 'Hiragino Sans'], ['ko', 'Apple SD Gothic Neo'],
  ]) {
    await speak(page, language);
    const fonts = await page.run(() => getComputedStyle(document.body).fontFamily);
    assert.ok(fonts.includes(font), `${language} is drawn with ${fonts}`);
  }
  quiet();
  page.close();
}

/** Another language changes every word of ours, and nothing about where the user is. */
async function staysPut() {
  const page = await openPage({ width: 390, touch: true });
  await page.load('phone-scripted', PHONE);
  await page.tap(tab(3));
  await page.run(() => void (document.querySelector('.list').scrollTop = 200));
  await page.tap(row('codex:birds'));
  const look = () => page.run(() => ({
    place: {
      conversation: document.querySelector('.right .ttl h2')?.innerText,
      tab: [...document.querySelectorAll('[role=tab]')].findIndex((one) => one.ariaSelected === 'true'),
      scrolled: document.querySelector('.list').scrollTop,
    },
    words: [...document.querySelectorAll('[role=tab], .list h3, .right .time')].map((one) => one.textContent),
  }));
  const before = await look();
  assert.deepEqual([before.place.tab, before.place.scrolled], [2, 200]);
  await speak(page, 'de');
  const after = await look();
  assert.deepEqual(after.place, before.place);
  assert.ok(after.words.length > 5);
  after.words.forEach((word, index) => assert.notEqual(word, before.words[index], `"${word}" is the same in English`));
  quiet();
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
    back: document.querySelector('.conv [data-back]') !== null,
  }));
  const wide = await look();
  assert.deepEqual({ ...wide, title: '' }, { layout: 'wide', list: true, title: '', back: false });
  await page.resize(759);
  assert.deepEqual(await look(), { layout: 'narrow', list: false, title: wide.title, back: true });
  await page.resize(760);
  assert.deepEqual(await look(), wide);
  quiet();
  page.close();
}

runCheck('start', async () => {
  const checks = [starts, wordsFirst, staysClear, asksOnlyForATap, follows, staysPut, narrows];
  for (const check of checks) await check();
  return `the page starts from a file and a server without another request, reads only what the user opened, and follows its shell; ${checks.length} parts`;
});
