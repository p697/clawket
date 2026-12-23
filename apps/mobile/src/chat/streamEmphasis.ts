import { isCjkCodePoint } from './cjkText';

type Opener = { mark: string; count: number; length: number; closes: boolean };

const word = (char: string | undefined) => !!char && /[\p{L}\p{N}_]/u.test(char);
const space = (char: string | undefined) => !char || /\s/.test(char);
const punctuation = (char: string | undefined) => !!char && /[\p{P}\p{S}]/u.test(char);
const cjk = (char: string | undefined) => !!char && isCjkCodePoint(char.codePointAt(0)!);
const plainWord = (char: string | undefined) => word(char) && !cjk(char);

// The parsers' rule for `*`, `_` and `~~` (docs/4.0/desktop-web.md, 中文标点旁的强调):
// Chinese punctuation counts as a letter, so `**好。**后` closes.
function sides(mark: string, before: string | undefined, after: string | undefined) {
  const opens = !space(after) && (!punctuation(after) || cjk(after) || space(before) || punctuation(before) || cjk(before));
  const closes = !space(before) && (!punctuation(before) || cjk(before) || space(after) || punctuation(after) || cjk(after));
  if (mark !== '_' || !opens || !closes) return { opens, closes };
  return { opens: punctuation(before), closes: punctuation(after) };
}

/** Emphasis never crosses into the next list item, heading, quote or table cell. */
function lastInlineStart(text: string): number {
  const start = text.lastIndexOf('\n') + 1;
  const row = text.slice(start);
  if (/^\s*\|/.test(row)) return start + row.lastIndexOf('|') + 1;
  let from = 0;
  for (const match of text.matchAll(/^[ \t]*(?:(?:[-*+]|\d{1,9}[.)]|#{1,6})[ \t]+|>[ \t]?)+/gm)) from = match.index + match[0].length;
  const heading = [...text.slice(0, start).matchAll(/^ {0,3}#{1,6}[ \t].*\n/gm)].pop();
  return heading ? Math.max(from, heading.index + heading[0].length) : from;
}

/**
 * Close the emphasis an unfinished line has opened and hold back marks that
 * have no words yet, so a reply never shows its asterisks while it arrives.
 * `next` is the character already received after the shown text.
 */
export function closeStreamEmphasis(text: string, next?: string): string {
  const open: Opener[] = [];
  let index = lastInlineStart(text);
  let address = -1;
  let escaped = -1;
  while (index < text.length) {
    const char = text[index];
    if (char === '\\') {
      index += 2;
      escaped = index;
      continue;
    }
    if (char === '`') {
      const ticks = /^`+/.exec(text.slice(index))![0];
      let end = index + ticks.length;
      for (const run of text.slice(end).matchAll(/`+/g)) {
        if (run[0] !== ticks) continue;
        end += run.index + ticks.length;
        break;
      }
      index = end;
      continue;
    }
    // Marks inside a link target or an address belong to it.
    if (char === ']' && text[index + 1] === '(') {
      const target = /^\]\([^)\n]*\)?/.exec(text.slice(index))!;
      index += target[0].length;
      continue;
    }
    if (char === ':' && text.startsWith('://', index)) {
      address = index + /^[\x21-\x7e]*/.exec(text.slice(index))![0].length;
      index += 3;
      continue;
    }
    if (char !== '*' && char !== '_' && char !== '~') {
      index += 1;
      continue;
    }
    let end = index + 1;
    while (text[end] === char) end += 1;
    let length = end - index;
    const start = index;
    index = end;
    if (char === '_' && start < address) continue;
    const before = [...text.slice(Math.max(0, start - 2), start)].pop();
    const last = end === text.length;
    const after = last ? next : String.fromCodePoint(text.codePointAt(end)!);
    const top = open.findLast((item) => item.mark === char);
    if (last && (after === undefined || after === char)) {
      // The run may still grow. A short closer or a bare opener waits.
      const partial = !!top && length < top.count && !space(before);
      const literal = start === escaped || (char === '~' && length === 1 && after === undefined);
      if (partial) return finish(text.slice(0, start), open);
      if (!top || space(before)) {
        if (literal || !sides(char, before, '字').opens) break;
        return finish(text.slice(0, start), open);
      }
    }
    if (char === '~' && length !== 2) continue;
    const { opens, closes } = sides(char, before, after);
    // A lone mark would run together with the closers added after it.
    if (last && !opens && !closes && open.length) return finish(text.slice(0, start), open);
    while (closes && length) {
      const at = open.findLastIndex((item) => item.mark === char && (char !== '~' || item.count === 2)
        && !((item.closes || opens) && (item.length + end - start) % 3 === 0 && ((end - start) % 3 || item.length % 3)));
      if (at < 0) break;
      const used = Math.min(open[at].count, length, 2);
      open.splice(at + 1);
      open[at].count -= used;
      if (!open[at].count) open.pop();
      length -= used;
    }
    if (!opens || !length) continue;
    // 5*3 is arithmetic until a second mark says otherwise.
    if (length === 1 && plainWord(before) && plainWord(after)) continue;
    if (last) return finish(text.slice(0, end - length), open);
    open.push({ mark: char, count: length, length: end - start, closes });
  }
  return finish(text, open);
}

function finish(text: string, open: Opener[]): string {
  if (!open.length) return text;
  return text.trimEnd() + open.reverse().map(({ mark, count }) => mark.repeat(count)).join('');
}
