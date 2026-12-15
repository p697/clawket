import { literalMatches, matchExcerpt, MAX_CHAT_MATCHES } from '../../mobile/src/chat/text-matches';

// Work from rendered message text, never Markdown source or a host-side index.
// Copy buttons, delivery labels, progress, work records and attachments aren't speech.
export const bubbleSelector = 'article:is(.mine,.reply)[data-at] > .bubble:not([hidden],[data-live])';

function textRuns(root: Node, omitQuotes = false) {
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
      (omitQuotes && node.matches('.sentQuote')) ||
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

export type TextHit = { bubble: HTMLElement; node: Text; offset: number; range: Range; context: string };

export function findInTimeline(area: HTMLElement, query: string, before?: HTMLElement) {
  const term = query.trim();
  const hits: TextHit[] = [];
  if (term) {
    const matches = literalMatches(term);
    const bubbles = Array.from(area.querySelectorAll<HTMLElement>(bubbleSelector));
    // Use live DOM order. A prepend changes row numbers, and the quoting
    // message or its replacements must never count as earlier matches.
    if (before) {
      const at = bubbles.findIndex((bubble) => bubble.contains(before));
      if (at < 0) return { hits, more: false };
      bubbles.length = at;
    }
    for (const bubble of bubbles.reverse()) {
      for (const run of textRuns(bubble, !!before).reverse()) {
        const text = run.map((part) => part.data).join('');
        const starts = matches.latest(text, MAX_CHAT_MATCHES + 1 - hits.length);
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
          if (hits.length === MAX_CHAT_MATCHES) return { hits, more: true };
          const { before, hit, after } = matchExcerpt(text, start, term.length);
          const context = before + hit + after;
          hits.push({ bubble, node: run[part], offset, range, context });
        }
      }
    }
  }
  return { hits, more: false };
}
