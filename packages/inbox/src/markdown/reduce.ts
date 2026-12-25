import type { Nodes, PhrasingContent, RootContent } from 'mdast';
import { completeLine } from './live';
import { wordsOf } from './html';
import { clarify } from './prepare';
import { parse, parseSentence } from './tree';

/** One line of a reply without its marks. */
export interface Passage {
  text: string;
  /** As long as `text`, with every character of code and of a bare address replaced by CODE. */
  prose: string;
  item: boolean;
  quote: boolean;
}

export const CODE = '\ufffc';

/** Every line of a reply without code blocks, with what it belongs to. */
export function passages(md: string): Passage[] {
  const out: Passage[] = [];
  const add = (nodes: readonly PhrasingContent[], item: boolean, quote: boolean) => {
    const text = wordsOf(nodes as RootContent[]).split('\n');
    const prose = masked(nodes).split('\n');
    text.forEach((line, index) => {
      const [start, end] = [line.search(/\S/), line.trimEnd().length];
      if (start < 0) return;
      out.push({ text: line.slice(start, end), prose: prose[index]!.slice(start, end), item, quote });
    });
  };
  const go = (nodes: readonly RootContent[], item: boolean, quote: boolean) => {
    for (const node of nodes) {
      if (node.type === 'paragraph' || node.type === 'heading') add(node.children, item, quote);
      else if (node.type === 'tableRow') {
        add(node.children.flatMap((cell, index) => [...(index ? [{ type: 'text', value: ' ' } as const] : []),
          ...cell.children.map((part) => part.type === 'break' ? { type: 'text', value: ' ' } as const : part)]), true, quote);
      } else if ('children' in node && node.type !== 'footnoteDefinition') {
        go(node.children as RootContent[], item || node.type === 'listItem', quote || node.type === 'blockquote');
      }
    }
  };
  go(parse(md).children, false, false);
  return out;
}

/** `wordsOf` with code and addresses blanked, character for character. */
function masked(nodes: readonly PhrasingContent[]): string {
  return nodes.map((node): string => {
    if (node.type === 'inlineCode') return blank(node.value);
    if (node.type === 'link') {
      const label = wordsOf(node.children as RootContent[]);
      return /^(?:https?:\/\/|www\.|mailto:)|^[^\s@]+@[^\s@]+$/i.test(label) ? blank(label) : masked(node.children);
    }
    return 'children' in node ? masked(node.children as PhrasingContent[]) : wordsOf([node as RootContent]);
  }).join('');
}

const blank = (value: string) => value.replace(/[^\n]/g, CODE);

/** One entry per line, without marks and without code blocks. For previews and for judging how a reply ends. */
export const lines = (md: string): string[] => passages(md).map((line) => line.text.replace(/\s+/g, ' '));

const KEPT = 2000;
/** A title is short. Marks behind this many characters stay as they are. */
const LONGEST = 1000;
const kept = new Map<string, string>();

/** One sentence without its marks, such as a title. A number or `#` at its start stays: it is a word here. */
export function bare(sentence: string, picture = ''): string {
  if (!/[*_`~[<\\&$]/.test(sentence)) return sentence;
  const known = `${picture}\n${sentence}`;
  const had = kept.get(known);
  if (had !== undefined) return had;
  const one = sentence.replace(/\s+/g, ' ').trim();
  const head = one.slice(0, LONGEST);
  // A title that was cut often holds only the first half of a mark.
  const cut = /(?:…|\.{3})$/.test(one) || one.length > 70;
  const clear = clarify(head);
  const words = wordsOf(parseSentence(cut ? completeLine(clear) : clear, { picture, live: cut }).children, picture);
  const result = (words + one.slice(LONGEST)).replace(/\s+/g, ' ').trim() || sentence;
  if (sentence.length <= 500) {
    if (kept.size >= KEPT) kept.clear();
    kept.set(known, result);
  }
  return result;
}

/** A reply as clean text to copy: paragraphs, numbers and indents stay, marks go. */
export function plain(md: string, picture = ''): string {
  const inline = (node: Nodes): string => {
    if (node.type === 'link') {
      const label = node.children.map(inline).join('');
      const shown = !/^https?:/i.test(node.url) || label === node.url || node.url === `http://${label}`;
      if (shown) return label;
      return /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]$/u.test(label) ? `${label}（${node.url}）` : `${label} (${node.url})`;
    }
    return 'children' in node ? (node.children as Nodes[]).map(inline).join('') : wordsOf([node as RootContent], picture);
  };
  const joined = (nodes: readonly Nodes[], gap: string) => nodes.map(block).filter(Boolean).join(gap);
  const block = (node: Nodes): string => {
    switch (node.type) {
      case 'paragraph':
      case 'heading':
        return inline(node);
      case 'code':
        return node.value;
      case 'thematicBreak':
        return '———';
      case 'list':
        return node.children.map((item, index) => {
          const mark = typeof item.checked === 'boolean' ? (item.checked ? '☑ ' : '☐ ')
            : node.ordered ? `${(node.start ?? 1) + index}. ` : '- ';
          return mark + joined(item.children, '\n').replace(/\n(?=.)/g, '\n' + ' '.repeat(mark.length));
        }).join('\n');
      case 'table':
        return node.children.map((row) => row.children.map((cell) => inline(cell).replace(/\n/g, ' ')).join('\t')).join('\n');
      case 'footnoteDefinition':
        return `${node.label ?? node.identifier}. ${joined(node.children, '\n')}`;
      default:
        return 'children' in node ? joined(node.children as Nodes[], '\n\n') : inline(node);
    }
  };
  return joined(parse(md, { picture }).children, '\n\n');
}
