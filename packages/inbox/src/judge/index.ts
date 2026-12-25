import { CODE, type Passage, passages } from '../markdown/reduce';
import { RULES, type Rules, type Script, sameLetters } from './rules';

export interface Judgement {
  /** The reply waits for an answer, could not go on, or is finished. Without positive evidence it is finished. */
  state: 'ask' | 'stuck' | 'done';
  /** The question, what is in the way, or the first sentence that says something. */
  line: string;
}

/** How much of the end can hold the question, and how long a line may be. */
const LAST_LINES = 4;
const LAST_CHARACTERS = 600;
const LONGEST = 120;

interface Sentence {
  text: string;
  /** What the rules read: letters in one form, code, addresses and quoted words blanked. */
  words: string;
  /** Stands in a list or a table. */
  item: boolean;
}

/** Whether a complete reply of an Agent needs its reader. Never give it a preview: one that is cut, or the reader's own words. */
export function judge(text: string): Judgement {
  const { head, tail } = ends(text.normalize('NFC'));
  const last = passages(tail);
  const opening = head === tail ? last : passages(head);
  const line = firstUseful(opening.length ? opening : last);
  const read = lastSentences(last);
  const rules = RULES[scriptOf(read.map((sentence) => sentence.words).join(' ')) ?? 'latin'];
  return verdict(read, rules) ?? { state: 'done', line };
}

/** What an Agent's own summary says it needs from the user: an answer, or help because it cannot go on. */
export function askOrStuck(need: string): 'ask' | 'stuck' {
  const read = lastSentences(passages(need.normalize('NFC')));
  const rules = RULES[scriptOf(need) ?? 'latin'];
  if (read.some(({ words }) => rules.need.test(words))) return 'ask';
  return verdict(read, rules)?.state === 'ask' ? 'ask' : 'stuck';
}

const LETTERS: readonly [Script, RegExp, number][] = [
  ['kana', /[\p{sc=Hiragana}\p{sc=Katakana}]/gu, 4],
  ['hangul', /\p{sc=Hangul}/gu, 4],
  ['han', /\p{sc=Han}/gu, 4],
  ['thai', /\p{sc=Thai}/gu, 2],
  ['devanagari', /\p{sc=Devanagari}/gu, 2],
  ['arabic', /\p{sc=Arabic}/gu, 2],
  ['cyrillic', /\p{sc=Cyrillic}/gu, 2],
  ['latin', /\p{sc=Latin}/gu, 1],
];

/** The script a text is written in, which chooses the rules. English names in it weigh less than its own letters. */
export function scriptOf(text: string): Script | undefined {
  let found: Script | undefined;
  let most = 0;
  let han = 0;
  let kana = 0;
  for (const [script, letters, weight] of LETTERS) {
    const count = (text.match(letters)?.length ?? 0) * weight;
    if (script === 'han') han = count;
    if (script === 'kana') kana = count;
    if (count > most) [found, most] = [script, count];
  }
  // Japanese mixes both. Chinese has no kana.
  return found === 'han' && kana * 8 > han ? 'kana' : found;
}

function verdict(read: Sentence[], rules: Rules): Judgement | undefined {
  // What a list holds is an answer or a choice. A question right before it asks for the choice only
  // when it asks what the Agent should do: "What changed?" is a title.
  const listed = !!read[read.length - 1]?.item;
  const said = read.filter((sentence) => !sentence.item || isQuestion(sentence, rules, false));
  // What only says goodbye, and "the rest is done" behind a question, hides nothing.
  for (let last = said[said.length - 1]; last; last = said[said.length - 1]) {
    const before = said[said.length - 2];
    const rest = before && rules.rest.test(last.words) && isQuestion(before, rules, true) && !rules.why.test(before.words);
    if (!rest && !rules.closing.test(last.words)) break;
    said.pop();
  }
  for (const sentence of said.slice(-2).reverse()) {
    if (isRequest(sentence, rules) || isQuestion(sentence, rules, !listed && sentence === said[said.length - 1])) {
      return { state: 'ask', line: short(sentence.text) };
    }
    // Someone who answers a question did not put it to the reader.
    if (rules.answer.test(sentence.words)) break;
  }
  let solved = false;
  for (const sentence of said.slice(-2).reverse()) {
    solved ||= rules.solved.test(sentence.words);
    if (!solved && isStuck(sentence, rules)) return { state: 'stuck', line: short(sentence.text) };
  }
  return undefined;
}

const MARKED = /[?？؟][\s)\]}）】」』”’"'»*]*$/u;
const EMOJI_BEHIND = /[\s\p{Extended_Pictographic}\u{fe0f}\u{200d}]+$/u;

/** `last`: nothing follows. A question before the last sentence is often one the writer answers. */
function isQuestion({ words }: Sentence, rules: Rules, last: boolean): boolean {
  if (MARKED.test(words)) return last || rules.directed.test(words) && !rules.why.test(words);
  return last && rules.unmarked.test(words) && !isAbout(words, rules) && !rules.why.test(words);
}

const isAbout = (words: string, rules: Rules) => rules.about.test(words) || rules.people.test(words);
const isRequest = ({ words }: Sentence, rules: Rules) => rules.request.test(words) && !isAbout(words, rules);
const isStuck = ({ words }: Sentence, rules: Rules) => !rules.condition.test(words)
  && (rules.stuck.test(words) || rules.halted.test(words) && !rules.people.test(words));

function lastSentences(all: readonly Passage[]): Sentence[] {
  const out: Sentence[] = [];
  let lines = 0;
  let left = LAST_CHARACTERS;
  for (let i = all.length - 1; i >= 0 && lines < LAST_LINES && left > 0; i--) {
    const passage = all[i]!;
    if (passage.quote) continue;
    // A list is one line, however long: the question before it asks which of them.
    if (!passage.item || !all[i + 1]?.item) lines++;
    if (!passage.item) left -= passage.text.length;
    out.unshift(...sentences(passage));
  }
  return out;
}

const QUOTED = /“[^”]{1,80}”|„[^“”]{1,80}[“”]|‘[^’]{1,80}’|«[^»]{1,80}»|「[^」]{1,80}」|『[^』]{1,80}』|《[^》]{1,80}》|"[^"]{1,80}"/g;
const END = /[。！？؟۔।॥]+[」』”’)）]*|…+(?=\s|$)|[.!?]+["'»”’)\]]*(?=\s|$)| {2,}/gu;

function sentences({ text, prose, item }: Passage): Sentence[] {
  const blank = prose.replace(QUOTED, (quote) => CODE.repeat(quote.length));
  const out: Sentence[] = [];
  let from = 0;
  const add = (to: number) => {
    const part = text.slice(from, to).trim();
    const before = out[out.length - 1];
    // An emoji or a bracket behind the mark belongs to what it closes.
    if (before && part && !/[\p{L}\p{N}]/u.test(part)) before.text += ` ${part}`;
    else if (part) out.push({ text: part.replace(/\s+/g, ' '), words: sameLetters(blank.slice(from, to).trim().replace(EMOJI_BEHIND, '')), item });
    from = to;
  };
  for (const match of blank.matchAll(END)) {
    const end = match.index + match[0].length;
    // `z. B.`, `Nr. 2` and `1. ` end nothing, and neither does a mark before a small letter.
    if (match[0][0] === '.' && /(?:^|[\s(])(?:\p{L}{1,2}|\d{1,3})$/u.test(blank.slice(Math.max(0, match.index - 5), match.index))) continue;
    if (/^[.!?…]/.test(match[0]) && /^\s*\p{Ll}/u.test(blank.slice(end, end + 8))) continue;
    add(end);
  }
  add(text.length);
  return out;
}

function firstUseful(all: readonly Passage[]): string {
  let first = '';
  for (const passage of all) {
    for (const { text } of sentences(passage)) {
      if ([...text].length > 5 && !/[:：]$/.test(text)) return short(text);
      first ||= text;
    }
  }
  return short(first);
}

/** Cut between two characters as people count them, never inside an emoji or an accented letter. */
function short(text: string): string {
  if (text.length <= LONGEST) return text;
  const Segmenter = (Intl as { Segmenter?: typeof Intl.Segmenter }).Segmenter;
  const characters = Segmenter
    ? Array.from(new Segmenter(undefined, { granularity: 'grapheme' }).segment(text.slice(0, 1000)), ({ segment }) => segment)
    : text.slice(0, 1000).match(/\P{M}(?:\p{M}|\u200d\P{M}|\p{Emoji_Modifier})*/gu) ?? [];
  let out = '';
  for (const character of characters) {
    if (out.length + character.length > LONGEST - 1) break;
    out += character;
  }
  return out.trimEnd() + '…';
}

const HEAD = 2_000;
const TAIL = 6_000;

/** A very long reply is judged by its beginning and its end. Both are cut at an empty line outside a code block. */
function ends(text: string): { head: string; tail: string } {
  if (text.length <= HEAD + TAIL) return { head: text, tail: text };
  let fence = '';
  let at = 0;
  let head = 0;
  let tail = 0;
  for (const line of text.split('\n')) {
    const mark = /^[ \t>]*(`{3,}|~{3,})/.exec(line)?.[1];
    if (mark && !fence) fence = mark;
    else if (mark && mark[0] === fence[0] && mark.length >= fence.length) fence = '';
    else if (!fence && !line.trim()) {
      if (at <= HEAD) head = at;
      if (at <= text.length - TAIL) tail = at;
    }
    at += line.length + 1;
  }
  return { head: text.slice(0, head || HEAD), tail: text.slice(tail || -TAIL) };
}
