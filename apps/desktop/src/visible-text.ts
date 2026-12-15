// Work from rendered message text, never Markdown source or a host-side index.
// Copy buttons, delivery labels, progress, work records and attachments aren't speech.
export const bubbleSelector = 'article:is(.mine,.reply)[data-at] > .bubble:not([hidden],[data-live])';

function textRuns(root: Node) {
  const runs: Text[][] = [];
  let current: Text[] = [];
  const flush = () => {
    if (current.length) runs.push(current);
    current = [];
  };
  function walk(node: Node) {
    if (node instanceof Text) {
      if (node.length) current.push(node);
      return;
    }
    if (
      !(node instanceof HTMLElement) ||
      node.matches('[hidden],[aria-hidden="true"],button,input,.codeBar,.delivery')
    )
      return;
    // Emphasis can split a word. Separate paragraphs and table cells cannot.
    const block = node.matches('p,li,h1,h2,h3,h4,h5,h6,br,pre,blockquote,th,td');
    if (block) flush();
    node.childNodes.forEach(walk);
    if (block) flush();
  }
  walk(root);
  flush();
  return runs;
}

export const visibleText = (part: Node) =>
  textRuns(part)
    .map((run) => run.map((node) => node.data).join(''))
    .join(' ');

export function literalMatches(query: string) {
  const term = query.trim();
  const pattern = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');
  // Keep the most recent matches, even in a single large code block.
  return (text: string, limit: number) => {
    if (!term || limit < 1) return [];
    const offsets: number[] = [];
    let count = 0;
    for (const match of text.matchAll(pattern)) {
      offsets[count++ % limit] = match.index!;
    }
    return count <= limit ? offsets : offsets.slice(count % limit).concat(offsets.slice(0, count % limit));
  };
}

export type TextHit = { bubble: HTMLElement; node: Text; offset: number; range: Range; context: string };
const MAX_HITS = 500;

export function findInTimeline(area: HTMLElement, query: string) {
  const term = query.trim();
  const hits: TextHit[] = [];
  if (term) {
    const matches = literalMatches(term);
    const bubbles = Array.from(area.querySelectorAll<HTMLElement>(bubbleSelector));
    for (const bubble of bubbles.reverse()) {
      for (const run of textRuns(bubble).reverse()) {
        const text = run.map((part) => part.data).join('');
        const starts = matches(text, MAX_HITS + 1 - hits.length);
        if (!starts.length) continue;
        let part = run.length - 1;
        let end = text.length;
        // Walk the text nodes backwards once, from the newest hit to the oldest.
        for (const start of starts.reverse()) {
          const range = document.createRange();
          while (part && start + term.length <= end - run[part].length) end -= run[part--].length;
          range.setEnd(run[part], start + term.length - end + run[part].length);
          while (part && start < end - run[part].length) end -= run[part--].length;
          const offset = start - end + run[part].length;
          range.setStart(run[part], offset);
          if (hits.length === MAX_HITS) return { hits, more: true };
          const context = text.slice(Math.max(0, start - 16), start + term.length + 24).trim();
          hits.push({ bubble, node: run[part], offset, range, context });
        }
      }
    }
  }
  return { hits, more: false };
}
