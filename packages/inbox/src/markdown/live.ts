import type { RootContent } from 'mdast';
import { parse, postprocess, preprocess } from 'micromark';
import type { Construct, Event, Extension } from 'micromark-util-types';
import { unified } from 'unified';
import { trackOpen, unfinishedTag } from './html';
import { scan } from './prepare';
import { markdownPlugins } from './syntax';
import { read } from './tree';

// The parser itself says what each star, underscore and tilde can do, where an address ends and what
// is code. Only its last step is left out: pairing the marks and turning the rest into text.
const parser = unified().use(markdownPlugins).freeze().data() as { micromarkExtensions?: (Extension | Extension[])[] };
const extensions = (parser.micromarkExtensions ?? []).flat();
const unpaired = (code: 42 | 95 | 126): Construct => {
  const found = extensions.map((extension) => extension.text?.[code]).filter((value) => value !== undefined);
  const construct = [found[found.length - 1]].flat()[0];
  if (!construct) throw new Error(`No syntax for character ${code}`);
  return { ...construct, resolveAll: undefined };
};
const open: Extension = {
  text: { 42: unpaired(42), 95: unpaired(95), 126: unpaired(126) },
  disable: { null: ['setextUnderline'] },
};
const MARK = new Set(['attentionSequence', 'strikethroughSequenceTemporary']);

/** Kinds of blocks. The last one to open is where the text is being written. */
const WORDS = new Set(['paragraph', 'atxHeading', 'tableData', 'tableHeader']);
const OTHER = new Set(['codeFenced', 'codeIndented', 'htmlFlow', 'thematicBreak', 'definition', 'gfmFootnoteDefinitionLabel']);

/** A line that is so far only the marks of a list, a heading, a rule, a fence or a formula. */
const BARE_LINE = /(^|\n)(?:[ \t]*>)*[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+\[[ xX]?\]?|[-=*_#>+]+|`{1,3}|~{1,3}|\d{1,9}[.)]?|\$\$?|\\\[?)[ \t]*$/;

/** The address behind `[1]:` belongs to links above it. Half of it would be another address. */
const DEFINITION = /(^|\n) {0,3}\[(?!\^)[^\]\n]{1,200}\]:[ \t]*[^\s]*$/;

/**
 * A reply that is still being written, ready to parse. Marks that have no end yet are closed, and
 * marks that have no words yet wait, so none is ever seen. The finished reply goes through `prepare`.
 */
export function completeLive(md: string): string {
  const { text, open: fence, from } = scan(md, true);
  // Inside code everything is shown, except a closing fence that is not complete.
  if (fence) {
    const line = text.lastIndexOf('\n') + 1;
    const tail = text.slice(line).trim();
    return line && tail && tail.length < fence.length && fence.startsWith(tail) ? text.slice(0, line - 1) : text;
  }
  const shown = withoutBareLine(withoutTableStart(text.replace(/\n$/, ''), from), from);
  const start = Math.max(from, lastBlankLine(shown));
  const block = shown.slice(start);
  const indent = /^\s*/.exec(block)![0];
  // Four spaces start code, counted from where the words of the list around it begin.
  if (width(indent) - listIndent(shown.slice(from, start), width(indent)) >= 4) return shown;
  return withoutBareLine(shown.slice(0, start) + indent + completeBlock(block.slice(indent.length)), from);
}

/** `completeLive` for one sentence that was cut. */
export const completeLine = (sentence: string): string => completeBlock(sentence);

function withoutBareLine(text: string, from: number): string {
  // Only the last line counts, and it can be long.
  const line = Math.max(from, text.lastIndexOf('\n'));
  return text.slice(0, line) + text.slice(line).replace(BARE_LINE, '$1').replace(DEFINITION, '$1');
}

/** A table is one only from its second line on. Until then its first line waits. */
function withoutTableStart(text: string, from: number): string {
  const starts: number[] = [];
  let at = text.length;
  while (at > from && starts.length < 3) {
    const start = Math.max(from, text.lastIndexOf('\n', at - 1) + 1);
    if (!/^[ \t>]*\|/.test(text.slice(start, at))) break;
    starts.push(start);
    at = start - 1;
  }
  if (!starts.length || starts.length > 2) return text;
  if (starts.length === 2) {
    const rule = text.slice(starts[0]).replace(/^[ \t>]*/, '').trimEnd();
    const head = text.slice(starts[1], starts[0]).replace(/^[ \t>]*/, '').trimEnd();
    if (/^\|[\s|:-]*-[\s|:-]*\|$/.test(rule) && cells(rule) === cells(head)) return text;
  }
  return text.slice(0, Math.max(from, starts[starts.length - 1]! - 1));
}

const cells = (row: string) => row.replace(/\\\|/g, '').split('|').length - (row.endsWith('|') ? 2 : 1);

function lastBlankLine(text: string): number {
  for (let end = text.length; end > 0;) {
    const start = text.lastIndexOf('\n', end - 1);
    if (start < 0) return 0;
    if (end < text.length && !text.slice(start + 1, end).trim()) return end + 1;
    end = start;
  }
  return 0;
}

const width = (space: string) => space.replace(/\t/g, '    ').length;

/** Where the words of the list item begin that a line with this indent continues. 0 outside a list. */
function listIndent(before: string, indent: number): number {
  for (let end = before.trimEnd().length; end > 0;) {
    const start = before.lastIndexOf('\n', end - 1);
    const line = before.slice(start + 1, end);
    const marker = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+/.exec(line)?.[0];
    if (marker && width(marker) <= indent) return width(marker);
    if (!marker && line.trim() && !/^[ \t]/.test(line)) return 0;
    end = start;
  }
  return 0;
}

/** Marks open at the same time. The first ones of more stay text. */
const MOST_OPEN = 50;

interface Run { mark: string; start: number; end: number; opens: boolean; closes: boolean }

/** The last paragraph, item or cell of a block with its open marks closed or held back. */
function completeBlock(written: string): string {
  const tag = unfinishedTag(written);
  let block = tag < 0 ? written : written.slice(0, tag);
  let { runs, code, scope, bracket, html } = marksOf(block);
  // The words behind the last tag of an HTML block. In <pre> only a sign such as &lt; can be cut.
  if (html !== undefined) {
    const lower = block.toLowerCase();
    if (lower.lastIndexOf('<pre') > Math.max(html - 1, lower.lastIndexOf('</pre'))) return block.replace(/&(?:#\d{0,5}|[a-z]{0,5})$/, '');
    const words = Math.max(block.lastIndexOf('<'), block.lastIndexOf('>')) + 1;
    return block.slice(0, words) + completeBlock(block.slice(words));
  }
  // A link shows only its label until its address is complete. A footnote waits.
  if (bracket) {
    const { start, label, labelEnd } = bracket;
    const shift = (at: number) => at >= label ? at - label + start : at;
    block = block.slice(0, start) + block.slice(label, labelEnd);
    runs = runs.filter((run) => run.end <= start || (run.start >= label && run.end <= labelEnd))
      .map((run) => ({ ...run, start: shift(run.start), end: shift(run.end) }));
    if (code) code = code.start < labelEnd ? { ...code, start: shift(code.start), end: shift(code.end) } : undefined;
  }
  if (code) {
    const { start, end, closing } = code;
    // In a table a backslash before | belongs to the table.
    const inside = block.slice(end).replace(closing[0] === '`' ? /[`\\]+$/ : /\s+$/, '');
    const before = runs.filter((run) => run.end <= start);
    if (inside.trim()) return block.slice(0, end) + inside + closing + pairs(before, block, start, scope, true).closing;
    block = block.slice(0, start);
    runs = before;
  }
  // An ending that can still turn into something without its first character: \* loses its
  // backslash, &lt; becomes a sign, ![…] a picture and ~~ a line.
  const tail = block.slice(scope);
  const at = /(?<!\\)(?:\\\\){0,20}\\$|&(?:#\d{0,5}|[a-z]{0,5})$|!$|(?<!~)~$/.exec(tail)?.index;
  const end = at === undefined ? block.length : scope + at;
  const { cut, closing } = pairs(runs.filter((run) => run.end <= end), block, end, scope, false);
  return closing ? block.slice(0, cut).trimEnd() + closing : block.slice(0, cut);
}

interface Marks {
  runs: Run[];
  /** Backticks or <code> that nothing has closed. */
  code?: { start: number; end: number; closing: string };
  /** A link whose address is not complete. */
  bracket?: { start: number; label: number; labelEnd: number };
  /** Where the last paragraph, item or cell begins. */
  scope: number;
  /** Where the HTML block begins that the text ends in. */
  html?: number;
}

function marksOf(block: string): Marks {
  const events = postprocess(parse({ extensions: [...extensions, open] }).document().write(preprocess()(block, undefined, true)));
  let marks: Marks = { runs: [], scope: block.length };
  let bracket = -1;
  let inLink = 0;
  let words = false;
  for (const [side, token] of events as Event[]) {
    const start = token.start.offset;
    const end = Math.min(token.end.offset, block.length);
    if (side === 'enter' && (WORDS.has(token.type) || OTHER.has(token.type))) {
      words = WORDS.has(token.type);
      marks = { runs: [], scope: words ? start : block.length, html: token.type === 'htmlFlow' ? start : undefined };
      bracket = -1;
    }
    if (token.type === 'link' || token.type === 'image') inLink += side === 'enter' ? 1 : -1;
    if (side !== 'enter' || inLink || !words) continue;
    const text = block.slice(start, end);
    if (MARK.has(token.type)) {
      const { _open, _close } = token as { _open?: boolean; _close?: boolean };
      marks.runs.push({ mark: text[0]!, start, end, opens: !!_open, closes: !!_close });
    } else if (token.type === 'htmlText') {
      if (!marks.code && /^<(?:code|tt)[\s>]/i.test(text)) marks.code = { start, end, closing: '</code>' };
      else if (marks.code?.closing[0] === '<' && /^<\/(?:code|tt)>$/i.test(text)) marks.code = undefined;
    } else if (token.type === 'data') {
      const ticks = marks.code ? null : /`+/.exec(text);
      if (ticks) marks.code = { start: start + ticks.index, end: start + ticks.index + ticks[0].length, closing: ticks[0] };
      if (text.includes('[')) bracket = start + text.lastIndexOf('[');
    }
  }
  if (bracket >= 0) marks.bracket = unfinishedLink(block, bracket);
  return marks;
}

// The address: <…>, a path on the computer, which may hold spaces, or anything without one. Then a title.
const LINK_START = /^\[([^[\]\n]*)(?:\](?:\((?:<[^>\n]*>?|(?:\/|~\/|\.{1,2}\/|file:|[a-z]:[\\/])[^()<>"\n]*|[^()\s]*(?:\([^()\s]*(?:\)[^()\s]*)?)*)(?:\s+["'(][^\n]*)?)?)?$/i;

/** `[label`, `[label]`, `[label](address` and the same with `!` before it, up to the end of the text. */
function unfinishedLink(block: string, at: number): Marks['bracket'] {
  const target = block.lastIndexOf('](');
  const start = target > at ? block.lastIndexOf('[', target - 1) : at;
  if (start < 0) return undefined;
  const label = LINK_START.exec(block.slice(start))?.[1];
  if (label === undefined) return undefined;
  const from = block[start - 1] === '!' ? start - 1 : start;
  return { start: from, label: start + 1, labelEnd: start + 1 + (label.startsWith('^') ? 0 : label.length) };
}

/**
 * Pairs the marks the way the parser does and closes what is left. `cut` is where the visible text
 * ends, unless visible code follows: then every mark before it stays.
 */
function pairs(runs: Run[], block: string, end: number, scope: number, codeFollows: boolean): { cut: number; closing: string } {
  const stack: (Run & { left: number })[] = [];
  let cut = end;
  runs.forEach((run) => {
    let left = run.end - run.start;
    const last = run.end === end && !codeFollows;
    const tilde = run.mark === '~';
    for (let at = stack.length - 1; run.closes && left && at >= 0; at--) {
      const opener = stack[at]!;
      if (opener.mark !== run.mark) continue;
      if (tilde ? opener.left !== left : (opener.closes || run.opens) && left % 3 && !((opener.left + left) % 3)) continue;
      const used = tilde || (opener.left > 1 && left > 1) ? 2 : 1;
      // The first half of a closing mark: the other half is on its way.
      if (last && used === 1 && opener.left > 1) break;
      stack.length = at + 1;
      opener.left -= used;
      left -= used;
      if (!opener.left) stack.pop();
      at = stack.length;
    }
    if (last && left) {
      // More of the same mark, or the words it opens, may follow.
      cut = run.end - left;
      return;
    }
    if (!left || !run.opens) return;
    stack.push({ ...run, start: run.end - left, left });
    // Nobody writes this many into each other.
    if (stack.length > MOST_OPEN) stack.shift();
  });
  for (let top = stack[stack.length - 1]; !codeFollows && top && !block.slice(top.start + top.left, cut).trim(); top = stack[stack.length - 1]) {
    cut = Math.max(scope, top.start);
    stack.pop();
  }
  return { cut, closing: stack.reverse().map(({ mark, left }) => mark.repeat(left)).join('') };
}

export interface Blocks { text: string; parts: string[] }

/** Splits a prepared text at its blocks, so that the finished ones are not drawn again. `was` is the result before it. */
export function blocks(now: string, was?: Blocks): Blocks {
  // Addresses and notes at the end belong to the whole text.
  if (/^ {0,3}\[[^\]\n]{1,200}\]:/m.test(now)) return { text: now, parts: [now] };
  const settled = was && was.parts.length > 2 ? was.parts.slice(0, -2) : [];
  const length = settled.reduce((sum, part) => sum + part.length, 0);
  const done = length && now.startsWith(was!.text.slice(0, length)) ? settled : [];
  const rest = done.length ? now.slice(length) : now;
  const starts = cuts(rest, read(rest).children);
  const parts = starts.length ? starts.map((start, index) => rest.slice(start, starts[index + 1])) : rest ? [rest] : [];
  return { text: now, parts: [...done, ...parts] };
}

function cuts(text: string, nodes: RootContent[]): number[] {
  const starts: number[] = [];
  // Between <details> and </details> there is no place to cut.
  const openTags: string[] = [];
  nodes.forEach((node, index) => {
    if (!openTags.length) starts.push(index ? text.lastIndexOf('\n', node.position!.start.offset! - 1) + 1 : 0);
    if (node.type === 'html') trackOpen(openTags, node.value);
  });
  return starts;
}
