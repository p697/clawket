import type { ListItem, PhrasingContent, RootContent, TableCell, TableRow, Text } from 'mdast';

// Agents mix a little HTML into Markdown. A fixed list of formatting tags becomes the Markdown it
// stands for. No element, attribute or address of the text survives this: a tag that is not on the
// list, does not close or sits too deep stays visible as the text it is.

/** Tags inside each other beyond this stay text, and so do all tags of a reply after this many. */
const DEEPEST = 8;
const MOST_TAGS = 2000;

const named = (tag: string) => (children: PhrasingContent[]): PhrasingContent => ({ type: 'emphasis', data: { hName: tag }, children });
const strong = (children: PhrasingContent[]): PhrasingContent => ({ type: 'strong', children });
const emphasis = (children: PhrasingContent[]): PhrasingContent => ({ type: 'emphasis', children });
const strike = (children: PhrasingContent[]): PhrasingContent => ({ type: 'delete', children });

/** Tags within a line. `code` keeps its source and `span` leaves only its words. */
const INLINE = new Map<string, ((children: PhrasingContent[]) => PhrasingContent) | 'code' | 'span'>([
  ['b', strong], ['strong', strong], ['i', emphasis], ['em', emphasis], ['s', strike], ['del', strike], ['strike', strike],
  ['u', named('u')], ['ins', named('u')], ['kbd', named('kbd')], ['sub', named('sub')], ['sup', named('sup')],
  ['mark', named('mark')], ['small', named('small')], ['code', 'code'], ['tt', 'code'], ['span', 'span'], ['font', 'span'],
]);
/** Tags around lines, each with the only parents it may have. */
const ROWS = ['table', 'thead', 'tbody', 'tfoot'];
const FLOW = new Map<string, readonly string[] | undefined>([
  ...['p', 'div', 'center', 'section', 'details', 'summary', 'blockquote', 'dl', 'dt', 'dd', 'ul', 'ol', 'table', 'pre', 'hr',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6'].map((tag) => [tag, undefined] as const),
  ['li', ['ul', 'ol']], ['thead', ['table']], ['tbody', ['table']], ['tfoot', ['table']], ['tr', ROWS], ['td', ['tr']], ['th', ['tr']],
]);
const VOID = new Set(['br', 'hr']);
/** A link or a picture written in HTML is shown as written, inside whatever is around it. */
const AS_WRITTEN = new Set(['a', 'img']);

const TAG = /<(\/?)([a-z][a-z0-9]*)(?=[\s/>])([^<>]{0,300})>/gi;
const ONE_TAG = new RegExp(`^${TAG.source}$`, 'i');
/** `a <b and c> d` compares. An attribute has a value, except for the one of <details>. */
const ATTRIBUTE = /(?:\s+(?:[a-z][\w:-]*\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=]+)|open))*/.source;
const ATTRIBUTES = new RegExp(`^${ATTRIBUTE}\\s*\\/?$`, 'i');
/** The same with the last one still being typed. */
const UNFINISHED = new RegExp(`^${ATTRIBUTE}(?:\\s+[a-z][\\w:-]*(?:\\s*=\\s*(?:"[^"]*|'[^']*|[^\\s"'=]*))?|\\s*\\/?)$`, 'i');
const isKnown = (name: string) => INLINE.has(name) || FLOW.has(name) || VOID.has(name);

/** Tags of one reply that may still be read. Shared by all of its parts, so a hostile one stays cheap. */
export interface Budget { tags: number }
export const budget = (): Budget => ({ tags: MOST_TAGS });

export const text = (value: string): Text => ({ type: 'text', value });
const line = (value: string): RootContent => ({ type: 'paragraph', children: [text(value)] });
/** HTML shown as what was written. */
const source = (html: string): RootContent => html.trim().includes('\n') ? { type: 'code', lang: 'html', value: html } : line(html);

const ENTITY: Readonly<Record<string, string>> = { lt: '<', gt: '>', quot: '"', amp: '&', nbsp: ' ', '#39': "'", apos: "'" };
const decode = (value: string) => value.replace(/&(lt|gt|quot|amp|nbsp|apos|#39);/g, (_, name: string) => ENTITY[name]!);

/** The unfinished tag at the end of a text that is still being written, if it may become one of the list. */
export function unfinishedTag(end: string): number {
  const at = end.lastIndexOf('<');
  if (at < 0 || end.length - at > 200) return -1;
  const [, name, rest] = /^<\/?([a-z][a-z0-9]*)?(?:(\s[^<>]*|\/))?$/i.exec(end.slice(at)) ?? [];
  if (name === undefined) return /^<(?:\/|(?:https?:|mailto:|[\w.+-]{1,64}@)[^\s<>]*)?$/i.test(end.slice(at)) ? at : -1;
  const tag = name.toLowerCase();
  // <https://…> and <a@b.c> lose their brackets once they are complete.
  if (rest === undefined) {
    return [...INLINE.keys(), ...FLOW.keys(), ...VOID, 'https', 'mailto'].some((known) => known.startsWith(tag)) ? at : -1;
  }
  return isKnown(tag) && UNFINISHED.test(rest) ? at : -1;
}

/** Keeps the tags around lines that have opened and not closed, so that a reply is never cut inside one. */
export function trackOpen(open: string[], html: string): void {
  for (const [, closes, raw] of withoutCode(html, false).matchAll(TAG)) {
    const name = raw!.toLowerCase();
    if (!FLOW.has(name) || VOID.has(name) || name === 'pre') continue;
    if (!closes) open.length < DEEPEST && open.push(name);
    else if (open.includes(name)) open.length = open.lastIndexOf(name);
  }
}

interface Frame<Node> { tag: string; source: string; end: number; children: Node[] }

/**
 * The parts of one line. Tags arrive here as single nodes. `end`: the text stops here and is still
 * being written, so an open tag may yet close. `original` is the text the nodes point into.
 */
export function inlineTags(children: PhrasingContent[], original: string, left: Budget, end: boolean): PhrasingContent[] {
  if (!children.some((node) => node.type === 'html')) return children;
  const stack: Frame<PhrasingContent>[] = [{ tag: '', source: '', end: 0, children: [] }];
  // Tags too deep to open. Theirs are the next closing tags.
  const skipped: string[] = [];
  const top = () => stack[stack.length - 1]!;
  const giveUp = () => {
    const frame = stack.pop()!;
    top().children.push(text(frame.source), ...frame.children);
  };
  const close = (codeEnd?: number) => {
    const frame = stack.pop()!;
    const make = INLINE.get(frame.tag)!;
    if (make === 'span') top().children.push(...frame.children);
    else if (make === 'code') {
      const value = decode(original.slice(frame.end, codeEnd)) || wordsOf(frame.children);
      if (value) top().children.push({ type: 'inlineCode', value });
    } else if (frame.children.length) top().children.push(make(frame.children));
  };
  for (const node of children) {
    if (node.type !== 'html') {
      top().children.push(node);
      continue;
    }
    const tag = ONE_TAG.exec(node.value);
    const name = tag?.[2]!.toLowerCase() ?? '';
    if (!tag || !ATTRIBUTES.test(tag[3]!) || !(INLINE.has(name) || name === 'br') || left.tags <= 0) {
      top().children.push(text(node.value));
      continue;
    }
    left.tags--;
    if (name === 'br') top().children.push({ type: 'break' });
    else if (!tag[1]) {
      if (stack.length > DEEPEST) {
        skipped.push(name);
        top().children.push(text(node.value));
      } else stack.push({ tag: name, source: node.value, end: node.position?.end.offset ?? 0, children: [] });
    } else if (skipped[skipped.length - 1] === name) {
      skipped.pop();
      top().children.push(text(node.value));
    } else if (stack.some((frame) => frame.tag === name)) {
      while (top().tag !== name) giveUp();
      close(node.position?.start.offset);
    } else top().children.push(text(node.value));
  }
  while (stack.length > 1) {
    if (end) close();
    else giveUp();
  }
  return stack[0]!.children;
}

/**
 * Blocks between tags. One tag can open in one block and close in a later one, with Markdown between
 * them. `read` parses the text between two tags; it gets no tag of the FLOW list to see.
 */
export function flowTags(children: RootContent[], left: Budget, end: boolean, read: (md: string, end: boolean) => RootContent[]): RootContent[] {
  if (!children.some((node) => node.type === 'html')) return children;
  const stack: Frame<RootContent>[] = [{ tag: '', source: '', end: 0, children: [] }];
  const skipped: string[] = [];
  const top = () => stack[stack.length - 1]!;
  const giveUp = () => {
    const frame = stack.pop()!;
    top().children.push(line(frame.source), ...loose(frame.children));
  };
  const close = () => {
    const frame = stack.pop()!;
    top().children.push(...built(frame.tag, frame.children));
  };
  children.forEach((node, index) => {
    if (node.type !== 'html') {
      top().children.push(node);
      return;
    }
    const last = end && index === children.length - 1;
    const parts = left.tags > 0 ? cut(node.value, last) : undefined;
    if (!parts || parts.length > 2 * left.tags) {
      top().children.push(source(node.value));
      return;
    }
    parts.forEach((part, at) => {
      if ('md' in part) {
        const md = outdent(part.md);
        if (md.trim()) top().children.push(...read(md, last && at === parts.length - 1));
        return;
      }
      if ('code' in part) {
        if (part.code) top().children.push({ type: 'code', value: part.code });
        return;
      }
      const { tag, closes, source: written } = part;
      const parents = FLOW.get(tag);
      left.tags--;
      if (tag === 'hr') top().children.push(closes ? line(written) : { type: 'thematicBreak' });
      else if (!closes) {
        if (stack.length > DEEPEST) {
          skipped.push(tag);
          top().children.push(line(written));
        } else if (left.tags < 0 || (parents && !parents.includes(top().tag))) top().children.push(line(written));
        else stack.push({ tag, source: written, end: 0, children: [] });
      } else if (skipped[skipped.length - 1] === tag) {
        skipped.pop();
        top().children.push(line(written));
      } else if (stack.some((frame) => frame.tag === tag)) {
        while (top().tag !== tag) giveUp();
        close();
      } else top().children.push(line(written));
    });
  });
  while (stack.length > 1) {
    if (end) close();
    else giveUp();
  }
  return stack[0]!.children;
}

type Part = { md: string } | { code: string } | { tag: string; closes: boolean; source: string };

/** The same text with its code blocks blanked, because a tag in there is an example. */
function withoutCode(html: string, end: boolean): string {
  if (!/```|~~~/.test(html)) return html;
  const lines = html.split('\n');
  const blank = (from: number, to: number) => {
    for (let i = from; i < to; i++) lines[i] = ' '.repeat(lines[i]!.length);
  };
  let fence = '';
  let first = 0;
  lines.forEach((line, index) => {
    const mark = /^[ \t]*(`{3,}(?=[^`]*$)|~{3,})/.exec(line)?.[1];
    if (!fence) {
      if (mark) [fence, first] = [mark, index + 1];
    } else if (mark?.startsWith(fence) && line.trim() === mark) {
      blank(first, index);
      fence = '';
    }
  });
  // Without its end it is code only while the end is still being written.
  if (fence && end) blank(first, lines.length);
  return lines.join('\n');
}

/**
 * The text between two tags without the indentation all of its lines share, which only shows how
 * deep the tags sit. The rest of it means something in code and lists. The first line goes on behind a tag.
 */
function outdent(md: string): string {
  const [first, ...rest] = md.split('\n');
  let shared: string | undefined;
  for (const line of rest) {
    if (!line.trim()) continue;
    const indent = /^[ \t]*/.exec(line)![0];
    shared ??= indent;
    while (!indent.startsWith(shared)) shared = shared.slice(0, -1);
  }
  return [first!.trimStart(), ...rest.map((line) => line.slice(shared?.length ?? 0))].join('\n');
}

/** One HTML block as tags and the text between them. Undefined for a page or a snippet that is not formatting. */
function cut(html: string, end: boolean): Part[] | undefined {
  const parts: Part[] = [];
  const lower = html.toLowerCase();
  const seen = withoutCode(html, end);
  let from = 0;
  let at = 0;
  let strange = 0;
  for (const match of seen.matchAll(TAG)) {
    const name = match[2]!.toLowerCase();
    if (match.index < at || !(isKnown(name) ? ATTRIBUTES.test(match[3]!) : AS_WRITTEN.has(name))) continue;
    if (/<[/!?a-z]/i.test(seen.slice(at, match.index))) strange++;
    at = match.index + match[0].length;
    if (!FLOW.has(name)) continue;
    if (match.index > from) parts.push({ md: html.slice(from, match.index) });
    if (name === 'pre' && !match[1]) {
      const close = lower.indexOf('</pre>', at);
      if (close < 0 && !end) return undefined;
      const body = html.slice(at, close < 0 ? undefined : close);
      parts.push({ code: decode(body.replace(/^\s*<code\b[^<>]*>/i, '').replace(/<\/code>\s*$/i, '')).replace(/^\n|\n$/g, '') });
      at = close < 0 ? html.length : close + '</pre>'.length;
    } else parts.push({ tag: name, closes: !!match[1], source: match[0] });
    from = at;
  }
  if (strange || /<[/!?a-z]/i.test(seen.slice(at))) return undefined;
  if (from < html.length) parts.push({ md: html.slice(from) });
  return parts;
}

/** What a closed tag stands for. Whatever cannot be inside it goes before it, so nothing is lost. */
function built(tag: string, children: RootContent[]): RootContent[] {
  const level = /^h([1-6])$/.exec(tag)?.[1];
  if (level) return filled({ type: 'heading', depth: Number(level) as 1, children: phrases(children) });
  switch (tag) {
    case 'summary': {
      const words = phrases(children);
      return words.length ? [{ type: 'paragraph', children: [strong(words)] }] : [];
    }
    case 'blockquote':
      return filled({ type: 'blockquote', children: loose(children) as never });
    case 'ul':
    case 'ol': {
      const items = children.filter((node): node is ListItem => node.type === 'listItem');
      const others = loose(children.filter((node) => node.type !== 'listItem'));
      return [...others, ...filled({ type: 'list', ordered: tag === 'ol', spread: false, children: items })];
    }
    case 'li':
      return [{ type: 'listItem', spread: false, children: loose(children) as never }];
    case 'table': {
      const rows = children.filter((node): node is TableRow => node.type === 'tableRow');
      const others = loose(children.filter((node) => node.type !== 'tableRow'));
      return [...others, ...filled({ type: 'table', children: rows })];
    }
    case 'tr': {
      const cells = children.filter((node): node is TableCell => node.type === 'tableCell');
      return [...loose(children.filter((node) => node.type !== 'tableCell')), ...filled({ type: 'tableRow', children: cells })];
    }
    case 'td':
    case 'th':
      return [{ type: 'tableCell', children: phrases(children) }];
    case 'thead':
    case 'tbody':
    case 'tfoot':
      return children;
    default:
      return loose(children);
  }
}

const filled = (node: RootContent & { children: unknown[] }): RootContent[] => node.children.length ? [node] : [];

/** Rows, cells and items that lost what they belong to. */
function loose(nodes: RootContent[]): RootContent[] {
  return nodes.flatMap((node): RootContent[] => {
    if (node.type === 'tableRow') return loose(node.children);
    if (node.type === 'tableCell') return filled({ type: 'paragraph', children: node.children });
    if (node.type === 'listItem') return loose(node.children);
    return [node];
  });
}

/** Blocks as one run of words, for a cell or a heading. */
function phrases(nodes: RootContent[]): PhrasingContent[] {
  return loose(nodes).flatMap((node, index) => [
    ...(index ? [{ type: 'break' } as const] : []),
    ...(node.type === 'paragraph' || node.type === 'heading' ? node.children : [text(wordsOf([node]))]),
  ]);
}

/** Only the words, without a mark. */
export function wordsOf(nodes: readonly RootContent[], picture = ''): string {
  return nodes.map((node): string => {
    if ('children' in node) return wordsOf(node.children as RootContent[], picture);
    if (node.type === 'break') return '\n';
    if (node.type === 'image') return node.alt || picture;
    return node.type !== 'definition' && 'value' in node ? node.value : '';
  }).join('');
}
