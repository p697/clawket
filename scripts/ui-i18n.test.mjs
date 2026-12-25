import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import { SUPPORTED_LOCALES } from '../apps/mobile/scripts/i18n-prune.mjs';
import { BUTTONS, CATALOGS, PHONE, checkCatalogs, checkRepository, checkSources, stringsOf } from './ui-i18n.mjs';

const root = new URL('..', import.meta.url);
const read = (file) => readFileSync(new URL(file, root), 'utf8');
/** The real catalogs, so a corruption stands alone in the failures. */
const real = {
  ...Object.fromEntries(Object.entries(CATALOGS).map(([catalog, folder]) => [catalog, Object.fromEntries(
    readdirSync(new URL(folder, root)).map((name) => [name.slice(0, -5), read(`${folder}/${name}`)]),
  )])),
  phone: Object.fromEntries(SUPPORTED_LOCALES.map((language) => [language, read(`${PHONE}/${language}/chat.json`)])),
};

const withText = (catalog, language, text) => ({ ...real, [catalog]: { ...real[catalog], [language]: text } });
/** One catalog with some phrases changed; `undefined` removes one. */
const withPhrases = (catalog, language, changes) =>
  withText(catalog, language, JSON.stringify({ ...JSON.parse(real[catalog][language]), ...changes }));
const failuresOf = (texts) => checkCatalogs(texts).failures;

const { codes } = checkCatalogs(real);
const failuresIn = (path, text) => checkSources([{ path, text }], codes).failures;

test('the repository passes, and the check says what it read', (t) => {
  const result = checkRepository();
  assert.deepEqual(result.failures, []);
  for (const count of [result.codes.inbox.size, result.codes.ui.size, result.checked, result.files, result.uses, result.used]) assert.ok(count > 0);
  t.diagnostic(`${result.checked} texts, ${result.files} source files, ${result.uses} uses of ${result.used} phrases`);
});

const BROKEN = [
  ['a missing key', 'ui', 'de', { 'home.pin': undefined }, 'de.json: home.pin is missing'],
  ['an extra key', 'ui', 'ja', { 'home.extra': 'x' }, 'ja.json: home.extra does not exist in English'],
  ['a wrong placeholder', 'inbox', 'fr', { 'error.appBusy': '{{agent}} travaille' }, 'fr.json: error.appBusy has the placeholders {{agent}} instead of {{app}}'],
  ['a placeholder nothing fills', 'inbox', 'fr', { 'error.appBusy': '{{app}} {{ app }}' }, 'error.appBusy has a placeholder that nothing fills'],
  ['a missing Arabic _two', 'inbox', 'ar', { 'notify.turnMany_two': undefined }, 'ar.json: notify.turnMany lacks the plural form _two'],
  ['a missing Russian _few', 'ui', 'ru', { 'home.yourTurn_few': undefined }, 'ru.json: home.yourTurn lacks the plural form _few'],
  ['a form Japanese never uses', 'inbox', 'ja', { 'notify.turnMany_one': '{{count}} 件' }, 'ja.json: notify.turnMany has an unused form _one'],
  ['a text beside its plural forms', 'inbox', 'ja', { 'notify.turnMany': '{{count}} 件' }, 'notify.turnMany has a text without a plural form'],
  // French says "one" for 0 too, so the number may not be left out as in "1 message".
  ['a number left out where the form stands for two', 'ui', 'fr', { 'home.queued_one': 'Un message en attente' }, 'home.queued_one has the placeholders none instead of {{count}}'],
  ['a number without plural forms', 'inbox', 'en', { 'error.many': '{{count}} errors' }, 'en.json: error.many says a number and needs plural forms'],
  ['a group without its fallback', 'inbox', 'en', { 'seat.other': undefined }, 'en.json: seat.other is missing'],
  ['an unknown group', 'inbox', 'en', { 'seats.gone': 'x' }, 'en.json: seats.gone is in an unknown group'],
  ['a page named like a group', 'ui', 'en', { 'error.oops': 'x' }, 'error.oops: a page may not have the name of a group'],
  ['a key that is a sentence', 'ui', 'en', { 'Open it': 'x' }, '"Open it" is not a name'],
  ['a tab that is too long', 'ui', 'de', { 'home.tabMine': 'Ich bin wieder dran' }, 'de.json: home.tabMine is 19 columns wide, at most 12 fit'],
  ['a Chinese tab that just fits', 'ui', 'zh-Hans', { 'home.tabMine': '现在轮到我回' }, null],
  ['a Chinese tab that is one character longer', 'ui', 'zh-Hans', { 'home.tabMine': '现在轮到我回了' }, 'zh-Hans.json: home.tabMine is 14 columns wide'],
  ['a button that is too long', 'inbox', 'es', { 'notify.deny': 'No permitirlo de ninguna manera' }, 'es.json: notify.deny is 31 columns wide, at most 24 fit'],
  ['a listed button that is gone', 'ui', 'en', { 'home.pin': undefined }, 'home.pin is listed in BUTTONS'],
  ['a stray plural form in a translation', 'ui', 'de', { 'home.pin_one': 'x', 'home.pin_few': 'x' }, 'de.json: home.pin has a form _one, but English has no plural forms'],
  ['a stray plural form in English', 'ui', 'en', { 'home.pin_one': 'x' }, 'en.json: home.pin has a form _one, but English has no plural forms'],
  ['a receipt the phone words otherwise', 'inbox', 'de', { 'work.command': 'Befehl lief' }, 'de.json: work.command differs from apps/mobile/src/i18n/locales/de/chat.json "Ran a command"'],
  ['a receipt whose English the phone does not have', 'inbox', 'en', { 'work.command': 'Ran one command' }, 'en.json: work.command differs from'],
  ['an empty text', 'ui', 'th', { 'home.pin': ' ' }, 'th.json key "home.pin" has an empty or non-string value'],
];
for (const [name, catalog, language, changes, expected] of BROKEN) {
  test(`catalogs: ${name}`, () => {
    const failures = failuresOf(withPhrases(catalog, language, changes));
    if (expected === null) assert.deepEqual(failures, []);
    else assert.ok(failures.some((failure) => failure.includes(expected)), failures.join('\n') || 'nothing failed');
  });
}

test('catalogs: malformed JSON, an empty catalog, a key written twice, a missing and an unknown language', () => {
  for (const [texts, expected] of [
    [withText('inbox', 'ko', '{ "seat.other": '), /ko\.json is malformed JSON/],
    [withText('inbox', 'ko', ''), /ko\.json is missing or empty/],
    [withText('ui', 'ko', '{}'), /ko\.json is empty/],
    [withText('ui', 'ko', '{ "home.pin": "a", "home.pin": "b" }'), /ko\.json.*home\.pin/],
    [withText('ui', 'ko', undefined), /ko\.json: is missing/],
    [withText('ui', 'nl', '{}'), /nl\.json: this language is not in supported-locales\.js/],
    [{ inbox: {}, ui: {} }, /en\.json: is missing/],
  ]) assert.match(failuresOf(texts).join('\n'), expected);
});

test('catalogs: a receipt the phone rewords, and a phone catalog that is gone', () => {
  const reworded = JSON.stringify({ ...JSON.parse(real.phone.ja), 'Ran a command': 'x' });
  assert.match(failuresOf(withText('phone', 'ja', reworded)).join('\n'), /ja\.json: work\.command differs from/);
  assert.match(failuresOf(withText('phone', 'ja', undefined)).join('\n'), /locales\/ja\/chat\.json is missing or empty/);
});

test('catalogs: English passed off as a translation', () => {
  assert.match(failuresOf(withText('ui', 'de', real.ui.en)).join('\n'), /de\.json: \d+ of \d+ phrases equal English; it looks untranslated/);
});

test('every listed button is read, and none twice', () => {
  const failures = failuresOf({ inbox: { ...real.inbox, en: '{ "error.other": "x" }' }, ui: { ...real.ui, en: '{ "home.other": "x" }' } });
  const missing = failures.filter((failure) => failure.includes('is listed in BUTTONS'));
  const labels = Object.values(BUTTONS).join(' ').split(' ');
  assert.equal(missing.length, labels.length);
  assert.equal(new Set(missing).size, labels.length);
});

test('sources: an unknown code fails wherever it stands in the engine', () => {
  const path = 'packages/engine/src/probe.ts';
  assert.deepEqual(failuresIn(path, "throw new Refused({ say: 'error.offline' });"), []);
  assert.deepEqual(failuresIn(path, "\nthrow new Refused({ say: 'error.offlin' });"), [`${path}:2: error.offlin is not a phrase in packages/inbox/src/locales`]);
  assert.match(failuresIn(path, "const LINE = { read: 'doing.reads' };").join(), /doing\.reads is not a phrase/);
  assert.match(failuresIn(path, "const why = gone ? { say: busy ? 'route.gone' : 'nope' } : 1;").join(), /nope is not a phrase/);
  assert.match(failuresIn(path, "const why = { say: 'home.pin' };").join(), /home\.pin is not a phrase/);
});

test('sources: a code put together must be able to match one', () => {
  const path = 'packages/engine/src/probe.ts';
  assert.deepEqual(failuresIn(path, 'const line = { say: `doing.browser.${name}` };'), []);
  assert.match(failuresIn(path, 'const line = `doings.${name}`; const next = `step.browsers.${name}`;').join(), /step\.browsers\.… is not a phrase/);
  assert.match(failuresIn(path, "const line = { say: 'doing.' + name };").join(), /doing\. is not a phrase/);
});

test('sources: what an Agent said, file names and 3.x method names are not codes', () => {
  assert.deepEqual(failuresIn('packages/engine/src/probe.ts', "const entry = { say: 'Reading the menu first.' }; open('state.json'); open('state.db');"), []);
  assert.deepEqual(failuresIn('apps/mobile/src/connection/probe.ts', "request('model.current');"), []);
  assert.match(failuresIn('apps/mobile/src/link/probe.ts', "const why = { say: 'model.current' };").join(), /model\.current is not a phrase/);
});

test('sources: Chinese text in a component fails, a rule that reads Chinese does not', () => {
  const path = 'packages/ui/src/probe.tsx';
  assert.deepEqual(failuresIn(path, 'const a = <b title="打开">x</b>;'), [`${path}:1: Chinese text belongs in a catalog: 打开`]);
  assert.match(failuresIn(path, 'const a = <b>\n  打开\n</b>;').join(), /Chinese text belongs in a catalog: 打开/);
  assert.match(failuresIn(path, 'const a = `${count} 条`;').join(), /Chinese text belongs in a catalog/);
  assert.deepEqual(failuresIn(path, '/* 打开 */ const asks = /吗？$/.test(line); // 打开'), []);
  const text = "const a = '打开';";
  assert.deepEqual(failuresIn('packages/inbox/src/judge/rules.ts', text), []);
  assert.match(failuresIn('packages/inbox/src/judge/index.ts', text).join(), /Chinese text belongs in a catalog/);
});

test('sources: a code handed to a call must be one, whatever its group', () => {
  const path = 'packages/engine/src/probe.ts';
  assert.match(failuresIn(path, "refuse('eror.offline');").join(), /eror\.offline is not a phrase/);
  assert.match(failuresIn(path, "throw this.refused(gone ? 'eror.gone' : 'error.offline');").join(), /eror\.gone is not a phrase/);
  assert.match(failuresIn('packages/ui/src/probe.tsx', "t('hom.pin');").join(), /hom\.pin is not a phrase/);
  assert.deepEqual(failuresIn(path, "refuse('error.offline'); refused('Not today.'); open('state.json'); on('session.created');"), []);
});

test('sources: the 4.0 folders of the phone are worded', () => {
  for (const path of ['apps/mobile/src/link/probe.ts', 'apps/mobile/src/client/probe.ts']) {
    assert.match(failuresIn(path, "const a = '打开';").join(), /Chinese text belongs in a catalog/);
    assert.match(failuresIn(path, "const a = 'error.offlin';").join(), /error\.offlin is not a phrase/);
  }
});

test('sources: the page may use the keys of both catalogs', () => {
  assert.deepEqual(failuresIn('packages/ui/src/probe.tsx', "t('home.pin'); t('home.queued', { count }); word({ say: 'state.done' });"), []);
  assert.match(failuresIn('packages/ui/src/probe.tsx', "t('home.pins');").join(), /home\.pins is not a phrase in either catalog/);
});

test('sources: a file that does not parse fails', () => {
  assert.throws(() => stringsOf('probe.ts', 'const a = ;'), /probe\.ts: Expression expected/);
  assert.match(failuresIn('packages/inbox/src/probe.ts', 'const a = ;').join(), /Expression expected/);
});
