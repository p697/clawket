#!/usr/bin/env node
// Checks the words of the 4.0 clients: both catalogs in every language, and every phrase code in source.
// How the phrases are looked up at run time is `createWord` in packages/inbox/src/say.ts.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { MAX_IDENTICAL_TO_ENGLISH_RATIO, SUPPORTED_LOCALES, parseLocaleCatalog } from '../apps/mobile/scripts/i18n-prune.mjs';

const REPOSITORY_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE_FILE = /\.[cm]?[jt]sx?$/;
const TEST_FILE = /(?:^|\/)__tests__\/|\.(?:test|spec)\.[cm]?[jt]sx?$/;

/** `group.name` codes that any part may send, and the `page.name` keys of the client page. */
export const CATALOGS = { inbox: 'packages/inbox/src/locales', ui: 'packages/ui/src/locales' };
/** While the old interface exists, the `work` phrases are its own: each key there is the English text. */
export const PHONE = 'apps/mobile/src/i18n/locales';
/** Every string in WORDED is checked. In SENDERS, mostly 3.x code, only what stands behind `say:` is a phrase. */
const WORDED = [
  'packages/inbox/src', 'packages/ui/src', 'packages/engine/src',
  'apps/mobile/src/inbox-source', 'apps/mobile/src/link', 'apps/mobile/src/client',
];
/** Folders the 4.0 phone code has yet to fill: no source there is not a failure. */
const PLANNED = ['apps/mobile/src/link', 'apps/mobile/src/client'];
/** The calls whose first argument is a code. `t` is the page's. */
const TAKES_CODE = ['refuse', 'refused'];
const SENDERS = ['packages/link/src', 'apps/mobile/src', 'apps/desktop/src', 'apps/bridge-cli/src'];

/** `createWord` falls back to `<group>.other`, so every group needs one. */
export const GROUPS = [
  'seat', 'tip', 'doing', 'step', 'stop', 'route', 'error', 'ask',
  'name', 'file', 'work', 'quota', 'model', 'note', 'state', 'notify',
];
const FORMS = ['zero', 'one', 'two', 'few', 'many', 'other'];
const KEY = /^[a-z]+(?:\.[A-Za-z0-9]+)+$/;
const KEY_FORM = new RegExp(`_(${FORMS.join('|')})$`);
const FILE_NAME = /\.(?:json|db|lock|bak|log|md|txt|[cm]?[jt]sx?|css|html|png|svg)$/;
const HAN = /\p{Script=Han}/u;

/** Tabs and buttons have little room. Counted in columns: a Chinese character fills two. */
const LONGEST_TAB = 12;
const LONGEST_BUTTON = 24;
const TAB = /^home\.tab/;
export const BUTTONS = {
  notify: 'allowOnce allowAlways allowSite deny doPlan dontPlan reply writeOther',
  parts: 'back close cancel ok next start retry more less copy',
  down: 'updateApp updateComputer pairAgain scanNew resume',
  home: 'newChat clearFilter clearToSearch noReply backToMe seen markRead pin unpin clearRecent',
  conv: 'sendNow sendAfter sendAgain edit takeBack forget sendHeld keepHeld copyOn quitGo allow showAll writeOwn answerThis answer '
    + 'seePro changeModel rename archive unarchive remove reset copyReply quote addDraft find earlierMatch laterMatch favorite unfavorite share skills makeJob',
  composer: 'send stop addImage addFile camera library paste',
  files: 'save openWith showFolder finder',
  devices: 'computers connections connectPhone canReply viewOnly turnOff askMore removeGo oldPairingEnd updateGo',
  settings: 'classicGo leave stay',
  notice: 'on noThanks gotIt goSettings test',
  phone: 'copyLink new',
  start: 'later connectComputer scan otherComputer sampleTry',
  quick: 'next',
};
const buttonsOf = (catalog) => Object.entries(BUTTONS)
  .filter(([page]) => GROUPS.includes(page) === (catalog === 'inbox'))
  .flatMap(([page, labels]) => labels.split(' ').map((label) => `${page}.${label}`));

const TWO_COLUMNS = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff00-\uff60]/u;
const NO_COLUMN = /[\p{Mn}\p{Cf}]/u;
const columns = (text) => [...text].reduce((sum, char) => sum + (NO_COLUMN.test(char) ? 0 : TWO_COLUMNS.test(char) ? 2 : 1), 0);

/** The plural forms a language uses for whole numbers, each with how many of the first 200 it covers. */
function formsOf(language) {
  const rules = new Intl.PluralRules(language);
  const covers = new Map([['other', 0]]);
  for (let count = 0; count <= 200; count += 1) covers.set(rules.select(count), (covers.get(rules.select(count)) ?? 0) + 1);
  return new Map(FORMS.filter((form) => covers.has(form)).map((form) => [form, covers.get(form)]));
}

const placeholders = (text) => [...new Set(Array.from(text.matchAll(/\{\{(\w+)\}\}/g), (match) => match[1]))].sort();
const listed = (names) => names.map((name) => `{{${name}}}`).join(' ') || 'none';

/** `{ 'home.queued': { one: '…', other: '…' }, 'home.pin': { '': '…' } }` */
function phrasesOf(entries) {
  const phrases = new Map();
  for (const [key, text] of Object.entries(entries)) {
    const [, form = ''] = KEY_FORM.exec(key) ?? [];
    const code = form ? key.slice(0, -form.length - 1) : key;
    phrases.set(code, { ...phrases.get(code), [form]: text });
  }
  return phrases;
}

function checkPhrase(code, texts, english, forms, fail) {
  const plural = english.other !== undefined;
  const have = Object.keys(texts);
  if (!plural) {
    if (!('' in texts)) return fail(`${code} has plural forms, but English has none`);
    for (const form of have.filter(Boolean)) fail(`${code} has a form _${form}, but English has no plural forms`);
  } else {
    const missing = [...forms.keys()].filter((form) => !have.includes(form));
    const extra = have.filter((form) => !forms.has(form));
    if (missing.length) fail(`${code} lacks the plural form ${missing.map((form) => `_${form}`).join(', ')}`);
    if (extra.length) fail(`${code} has ${extra.map((form) => (form ? `an unused form _${form}` : 'a text without a plural form')).join(', ')}`);
  }
  const wanted = plural ? [...new Set([...placeholders(english.other), 'count'])].sort() : placeholders(english['']);
  for (const [form, text] of Object.entries(texts)) {
    const name = form ? `${code}_${form}` : code;
    if (/[{}]/.test(text.replace(/\{\{\w+\}\}/g, ''))) fail(`${name} has a placeholder that nothing fills: ${text}`);
    const found = placeholders(text).join();
    // "أمران ينتظرانك" says the number in words. That works only for a form that stands for one number.
    const spoken = forms.get(form) === 1 && found === wanted.filter((entry) => entry !== 'count').join();
    if (found !== wanted.join() && !spoken) fail(`${name} has the placeholders ${listed(placeholders(text))} instead of ${listed(wanted)}`);
  }
}

function checkLengths(catalog, language, phrases, fail) {
  const longest = (code, limit) => {
    for (const text of Object.values(phrases.get(code) ?? {})) {
      const width = columns(text);
      if (width > limit) fail(`${code} is ${width} columns wide, at most ${limit} fit: ${text}`);
    }
  };
  if (catalog === 'ui') [...phrases.keys()].filter((code) => TAB.test(code)).forEach((code) => longest(code, LONGEST_TAB));
  for (const code of buttonsOf(catalog)) {
    if (language === 'en' && !phrases.has(code)) fail(`${code} is listed in BUTTONS of scripts/ui-i18n.mjs but does not exist`);
    longest(code, LONGEST_BUTTON);
  }
}

function checkPhoneWords(inbox, texts, problem, failures) {
  for (const language of SUPPORTED_LOCALES) {
    let phone;
    try {
      phone = parseLocaleCatalog(texts[language], `${PHONE}/${language}/chat.json`);
    } catch (error) {
      failures.push(error.message);
      continue;
    }
    for (const [code, english] of inbox.get('en')) {
      const text = inbox.get(language)?.get(code)?.[''];
      if (!code.startsWith('work.') || text === undefined) continue;
      if (phone[english['']] !== text) problem(language)(`${code} differs from ${PHONE}/${language}/chat.json ${JSON.stringify(english[''])}`);
    }
  }
}

/** Checks `{ inbox: { en: <file text>, … }, ui: { … }, phone: { … } }`. Returns the codes of each catalog. */
export function checkCatalogs(texts) {
  const failures = [];
  const codes = { inbox: new Set(), ui: new Set() };
  let checked = 0;
  for (const [catalog, folder] of Object.entries(CATALOGS)) {
    const files = texts[catalog] ?? {};
    const problem = (language) => (reason) => failures.push(`${folder}/${language}.json: ${reason}`);
    for (const language of Object.keys(files)) {
      if (!SUPPORTED_LOCALES.includes(language)) problem(language)('this language is not in supported-locales.js');
    }
    const read = new Map();
    for (const language of SUPPORTED_LOCALES) {
      if (files[language] === undefined) {
        problem(language)('is missing');
        continue;
      }
      try {
        read.set(language, phrasesOf(parseLocaleCatalog(files[language], `${folder}/${language}.json`)));
      } catch (error) {
        failures.push(error.message);
      }
    }
    const english = read.get('en');
    if (!english) continue;
    for (const [code, forms] of english) {
      codes[catalog].add(code);
      const group = code.split('.', 1)[0];
      if (!KEY.test(code)) problem('en')(`${JSON.stringify(code)} is not a name such as home.pin`);
      else if (catalog === 'inbox' && !GROUPS.includes(group)) problem('en')(`${code} is in an unknown group`);
      else if (catalog === 'ui' && GROUPS.includes(group)) problem('en')(`${code}: a page may not have the name of a group of the inbox catalog`);
      // The phrases of `work` come from the phone, which picks one or many itself.
      if (forms.other === undefined && group !== 'work' && placeholders(forms[''] ?? '').includes('count')) {
        problem('en')(`${code} says a number and needs plural forms`);
      }
    }
    if (catalog === 'inbox') {
      for (const group of GROUPS) if (!english.has(`${group}.other`)) problem('en')(`${group}.other is missing`);
    }
    for (const [language, phrases] of read) {
      const fail = problem(language);
      const forms = formsOf(language);
      let same = 0;
      for (const code of phrases.keys()) if (!english.has(code)) fail(`${code} does not exist in English`);
      for (const [code, reference] of english) {
        const translated = phrases.get(code);
        if (!translated) {
          fail(`${code} is missing`);
          continue;
        }
        checked += Object.keys(translated).length;
        checkPhrase(code, translated, reference, forms, fail);
        const last = (entry) => entry.other ?? entry[''];
        if (last(translated) === last(reference)) same += 1;
      }
      if (language !== 'en' && same / english.size > MAX_IDENTICAL_TO_ENGLISH_RATIO) {
        fail(`${same} of ${english.size} phrases equal English; it looks untranslated`);
      }
      checkLengths(catalog, language, phrases, fail);
    }
    if (catalog === 'inbox') checkPhoneWords(read, texts.phone ?? {}, problem, failures);
  }
  return { failures, codes, checked };
}

/** Looks through `a ? b : c`, `a ?? b` and casts to the literals a value can be. */
function outcomes(node) {
  if (ts.isConditionalExpression(node)) return [...outcomes(node.whenTrue), ...outcomes(node.whenFalse)];
  if (ts.isBinaryExpression(node)) return [...outcomes(node.left), ...outcomes(node.right)];
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) return outcomes(node.expression);
  return [node];
}

/** The strings of one source file. A template is `[before, after]` its first and last gap. */
export function stringsOf(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  if (source.parseDiagnostics.length > 0) {
    throw new Error(`${file}: ${ts.flattenDiagnosticMessageText(source.parseDiagnostics[0].messageText, ' ')}`);
  }
  const strings = [];
  const said = new Set();
  const calls = new Map();
  const add = (node, value) => strings.push({
    value, said: said.has(node), call: calls.get(node), line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
  });
  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (ts.isPropertyAssignment(node) && node.name.getText(source) === 'say') outcomes(node.initializer).forEach((entry) => said.add(entry));
    if (ts.isCallExpression(node) && node.arguments.length > 0) {
      const name = (ts.isPropertyAccessExpression(node.expression) ? node.expression.name : node.expression).getText(source);
      outcomes(node.arguments[0]).forEach((entry) => calls.set(entry, name));
    }
    if (ts.isStringLiteralLike(node)) add(node, node.text);
    else if (ts.isTemplateExpression(node)) add(node, [node.head.text, ...node.templateSpans.map((span) => span.literal.text)]);
    else if (ts.isJsxText(node)) add(node, node.text);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return strings;
}

/** Patterns that read what an Agent wrote, kept as text because they are joined. Nothing in here is shown. */
const READS_AGENTS = ['packages/inbox/src/judge/rules.ts'];

/**
 * Checks `files` (`{ path, text }`) against the codes. In the WORDED folders a string shaped like a code
 * of a known group must exist wherever it stands, and Chinese text belongs in a catalog. Comments and
 * regular expressions are free: a rule that reads Chinese shows none.
 */
export function checkSources(files, codes) {
  const failures = [];
  const used = new Set();
  let uses = 0;
  const pages = new Set([...codes.ui].map((code) => code.split('.', 1)[0]));
  for (const file of files) {
    const worded = WORDED.some((folder) => file.path.startsWith(`${folder}/`));
    const page = file.path.startsWith('packages/ui/');
    let strings;
    try {
      strings = stringsOf(file.path, file.text);
    } catch (error) {
      failures.push(error.message);
      continue;
    }
    const known = page ? [...codes.inbox, ...codes.ui] : [...codes.inbox];
    for (const { value, said, call, line } of strings) {
      const fail = (reason) => failures.push(`${file.path}:${line}: ${reason}`);
      const parts = [value].flat();
      const text = parts.join('…');
      if (worded && HAN.test(text) && !READS_AGENTS.includes(file.path)) fail(`Chinese text belongs in a catalog: ${text.trim().slice(0, 40)}`);
      const group = parts[0].split('.', 1)[0];
      const named = parts[0].includes('.') && (GROUPS.includes(group) || (page && pages.has(group)));
      const shaped = parts.length > 1 ? !/[^\w.]/.test(parts.join('')) : KEY.test(value) && !FILE_NAME.test(value);
      // Behind `say:` a text with a space is what an Agent said.
      const taken = worded && shaped && text.includes('.') && (TAKES_CODE.includes(call) || (page && call === 't'));
      if (!(said && !/\s/.test(text)) && !taken && !(worded && named && shaped)) continue;
      uses += 1;
      const found = parts.length > 1
        ? known.filter((code) => code.length > parts.join('').length && code.startsWith(parts[0]) && code.endsWith(parts.at(-1)))
        : known.filter((code) => code === value);
      if (found.length) found.forEach((code) => used.add(code));
      else if (parts.length === 1 || parts[0]) fail(`${text} is not a phrase in ${page ? 'either catalog' : CATALOGS.inbox}`);
    }
  }
  return { failures, uses, used };
}

function readRepository(root) {
  const texts = Object.fromEntries(Object.entries(CATALOGS).map(([catalog, folder]) => [catalog, existsSync(path.join(root, folder))
    ? Object.fromEntries(readdirSync(path.join(root, folder)).filter((name) => !name.startsWith('.'))
      .map((name) => [name.replace(/\.json$/, ''), readFileSync(path.join(root, folder, name), 'utf8')]))
    : {}]));
  texts.phone = Object.fromEntries(SUPPORTED_LOCALES
    .map((language) => [language, path.join(root, PHONE, language, 'chat.json')])
    .filter(([, file]) => existsSync(file))
    .map(([language, file]) => [language, readFileSync(file, 'utf8')]));
  const paths = new Set();
  const absent = [];
  const empty = [];
  for (const folder of [...WORDED, ...SENDERS]) {
    const found = !existsSync(path.join(root, folder)) ? [] : readdirSync(path.join(root, folder), { recursive: true })
      .map((name) => `${folder}/${name.split(path.sep).join('/')}`)
      .filter((name) => SOURCE_FILE.test(name) && !TEST_FILE.test(name));
    const workspace = folder.split('/').slice(0, 2).join('/');
    if (found.length === 0) (!PLANNED.includes(folder) && existsSync(path.join(root, workspace, 'package.json')) ? empty : absent).push(folder);
    found.forEach((name) => paths.add(name));
  }
  const files = [...paths].sort().map((name) => ({ path: name, text: readFileSync(path.join(root, name), 'utf8') }));
  return { texts, files, absent, empty };
}

export function checkRepository(root = REPOSITORY_ROOT) {
  const { texts, files, absent, empty } = readRepository(root);
  const catalogs = checkCatalogs(texts);
  const worth = files.filter(({ path: name, text }) => /\bsay\b/.test(text) || WORDED.some((folder) => name.startsWith(`${folder}/`)));
  const sources = checkSources(worth, catalogs.codes);
  const failures = [...empty.map((folder) => `${folder}: no source files were found`), ...catalogs.failures, ...sources.failures];
  if (sources.uses === 0) failures.push('no phrase code was found in any source file');
  return { failures, absent, codes: catalogs.codes, checked: catalogs.checked, files: files.length, uses: sources.uses, used: sources.used.size };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const result = checkRepository();
  const { inbox, ui } = result.codes;
  console.log(`ui i18n: ${inbox.size} codes and ${ui.size} page phrases in ${SUPPORTED_LOCALES.length} languages, ${result.checked} texts; `
    + `${result.uses} uses of ${result.used} phrases in ${result.files} source files, ${inbox.size + ui.size - result.used} not used yet`);
  if (result.absent.length) console.log(`no source yet: ${result.absent.join(', ')}`);
  if (result.failures.length) {
    for (const failure of result.failures) console.error(`  ${failure}`);
    console.error(`ui i18n failed: ${result.failures.length} problems`);
    process.exitCode = 1;
  }
}
