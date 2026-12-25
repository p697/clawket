import type { Definition, Link, PhrasingContent, Root, RootContent } from 'mdast';
import type { Extension } from 'micromark-util-types';
import remarkParse from 'remark-parse';
import { type Pluggable, type PluggableList, type Processor, unified } from 'unified';
import { type Budget, budget, flowTags, inlineTags, text } from './html';
import { prepare } from './prepare';
import { markdownPlugins } from './syntax';
import { destinationOf } from './url';

export interface ReplyOptions {
  /** The word for a picture without a name, in the reader's language. */
  picture?: string;
  /** The text is still being written, so a formatting tag open at its end may yet close. */
  live?: boolean;
}

const without = (...constructs: string[]): Pluggable => function (this: Processor) {
  const data = this.data() as { micromarkExtensions?: Extension[] };
  (data.micromarkExtensions ??= []).push({ disable: { null: constructs } });
};

/** What holds words. Everything else with children holds blocks. */
const PHRASING = new Set(['paragraph', 'heading', 'tableCell', 'emphasis', 'strong', 'delete', 'link']);
/** Nesting beyond this is flattened. The page draws nested text by recursion, which a hostile one could exhaust. */
const DEEPEST = 100;

/** The parser of a reply: whatever the text does, its words come out. */
const guard: Pluggable = function (this: Processor) {
  const parser = this.parser!;
  this.parser = (...input): Root => {
    try {
      return shallow(parser(...input) as Root);
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      return { type: 'root', children: [{ type: 'paragraph', children: [text(input[0])] }] };
    }
  };
};

function shallow(root: Root): Root {
  let level: (Root | RootContent)[] = [root];
  for (let depth = 0; level.length; depth++) {
    const next: RootContent[] = [];
    for (const node of level) {
      if (!('children' in node)) continue;
      if (depth < DEEPEST) for (const child of node.children) next.push(child);
      else Object.assign(node, { type: PHRASING.has(node.type) ? node.type : 'paragraph', children: [flat(node.children)] });
    }
    level = next;
  }
  return root;
}

/** The words of nodes at any depth. */
function flat(nodes: readonly RootContent[]): PhrasingContent {
  const words: string[] = [];
  const left = [...nodes].reverse();
  for (let node = left.pop(); node; node = left.pop()) {
    if ('children' in node) for (let i = node.children.length - 1; i >= 0; i--) left.push(node.children[i]!);
    else if (node.type !== 'definition' && 'value' in node) words.push(node.value);
  }
  return text(words.join(''));
}

// In a conversation `---` below a line of text is a rule, never a heading made of that text.
const syntax: PluggableList = [guard, ...markdownPlugins, without('setextUnderline')];
const reader = unified().use(remarkParse).use(syntax).freeze();
/** Between two HTML tags, where a tag on a line of its own starts no HTML block again. */
const inner = unified().use(remarkParse).use([...syntax, without('htmlFlow')]).freeze();
/** One sentence: a number, `#` or `-` at its start is a word. */
const sentence = unified().use(remarkParse).use([...syntax, without('list', 'headingAtx', 'blockQuote', 'thematicBreak',
  'codeFenced', 'codeIndented', 'htmlFlow', 'definition', 'gfmFootnoteDefinition', 'table')]).freeze();

/** What react-markdown takes to draw a reply. Its text goes through `prepare`, or `completeLive` while it is being written. */
export function replyPlugins(options: ReplyOptions = {}): PluggableList {
  return [...syntax, () => (tree: Root, file: { toString(): string }) => settle(tree, String(file), options)];
}

/** A finished reply as a tree that holds no HTML, no remote picture and no address `destinationOf` refuses. */
export const parse = (md: string, options: ReplyOptions = {}): Root => parsePrepared(prepare(md), options);

export function parsePrepared(prepared: string, options: ReplyOptions = {}): Root {
  return settle(read(prepared), prepared, options);
}

/** Without the last step: the blocks as they are in the source. */
export const read = (prepared: string): Root => reader.parse(prepared);

export function parseSentence(prepared: string, options: ReplyOptions = {}): Root {
  return settle(sentence.parse(prepared), prepared, options);
}

interface Settling {
  options: ReplyOptions;
  definitions: ReadonlyMap<string, Definition>;
  left: Budget;
}

function settle(root: Root, original: string, options: ReplyOptions): Root {
  const definitions = new Map<string, Definition>();
  collect(root, definitions);
  root.children = blocks(root.children, original, !!options.live, { options, definitions, left: budget() });
  return root;
}

function collect(node: Root | RootContent, definitions: Map<string, Definition>): void {
  if (node.type === 'definition' && !definitions.has(node.identifier)) definitions.set(node.identifier, node);
  if ('children' in node) for (const child of node.children) collect(child, definitions);
}

/** The page fills short rows up to the width of the table. A few lines of text must not become a million cells. */
const MOST_CELLS = 5000;

function blocks(children: RootContent[], original: string, end: boolean, state: Settling): RootContent[] {
  const settled = children.filter((node) => node.type !== 'definition').map((node, index, all) => {
    settleInside(node, original, end && index === all.length - 1, state);
    return node;
  });
  return flowTags(settled, state.left, end, (md, last) => blocks(inner.parse(md).children, md, last, state));
}

function settleInside(node: RootContent, original: string, end: boolean, state: Settling): void {
  if (!('children' in node)) return;
  if (node.type === 'table' && (node.align?.length ?? 0) * node.children.length > MOST_CELLS) node.align = undefined;
  node.children = PHRASING.has(node.type)
    ? words(node.children as PhrasingContent[], original, end, node.type === 'link', state)
    : blocks(node.children as RootContent[], original, end, state) as never;
}

function words(children: PhrasingContent[], original: string, end: boolean, linked: boolean, state: Settling): PhrasingContent[] {
  const out: PhrasingContent[] = [];
  children.forEach((node, index) => {
    const last = end && index === children.length - 1;
    switch (node.type) {
      case 'text':
        out.push(...broken(withBracket(out[out.length - 1], node.value)));
        return;
      case 'link':
        out.push(...link(node, words(node.children, original, last, true, state), linked));
        return;
      case 'linkReference': {
        const url = state.definitions.get(node.identifier)?.url;
        const inside = words(node.children, original, last, linked || url !== undefined, state);
        // Without its address it is only brackets.
        if (url === undefined) out.push(text(original.slice(node.position?.start.offset, node.position?.end.offset)));
        else out.push(...link({ type: 'link', url, children: [] }, inside, linked));
        return;
      }
      case 'image':
      case 'imageReference': {
        const url = node.type === 'image' ? node.url : state.definitions.get(node.identifier)?.url;
        const name = node.alt || state.options.picture || '';
        const target = url === undefined ? undefined : destinationOf(url);
        // A picture on the computer comes through files. A remote one is an address to open: loading
        // it would tell its host what is being read.
        if (target?.kind === 'file' && !linked) out.push({ type: 'image', url: url!, alt: name });
        else if (target?.kind === 'web' && !linked && name) out.push({ type: 'link', url: target.url, children: [text(name)] });
        else if (name) out.push(text(name));
        return;
      }
      default:
        if ('children' in node) node.children = words(node.children, original, last, linked, state) as never;
        out.push(node);
    }
  });
  return inlineTags(out, original, state.left, end);
}

/** An address that Chinese punctuation ends gives up its last bracket, even one that closes a bracket inside it. */
function withBracket(before: PhrasingContent | undefined, value: string): string {
  if (!value.startsWith(')') || before?.type !== 'link') return value;
  const [label] = before.children;
  if (label?.type !== 'text' || !before.url.endsWith(label.value) || !/^[^()]*\([^()]*$/.test(label.value)) return value;
  label.value += ')';
  before.url += ')';
  return value.slice(1);
}

/** A line break is one, also without two spaces before it. */
function broken(value: string): PhrasingContent[] {
  const lines = value.split('\n');
  if (lines.length === 1) return [text(value)];
  return lines.flatMap((line, index) => {
    let words = index ? line.trimStart() : line;
    if (index < lines.length - 1) words = words.trimEnd();
    return [...(index ? [{ type: 'break' } as const] : []), ...(words ? [text(words)] : [])];
  });
}

function link(node: Link, children: PhrasingContent[], linked: boolean): PhrasingContent[] {
  if (linked || !destinationOf(node.url)) return children;
  const only = children.length === 1 && children[0]!.type === 'text' ? children[0].value : '';
  // GFM looks for addresses a second time, where the parser saw none, and runs over Chinese punctuation.
  const over = !node.position && /^(?:https?:|www\.)/i.test(only) ? only.search(/[^\p{ASCII}\p{L}\p{M}\p{N}]/u) : -1;
  if (over > 0) {
    const url = node.url.slice(0, node.url.length - only.length + over);
    return [{ ...node, url, children: [text(only.slice(0, over))] }, text(only.slice(over))];
  }
  return children.length ? [{ ...node, children }] : [];
}
