import { literalMatches } from '@clawket/inbox';
import type { Match } from './matches';

export function clearMatch() {
  CSS.highlights?.delete('found-in-turn');
}

/** Select a line in the rendered answer without changing the Markdown or replacing the user's own selection. */
export function pointToMatch(turn: HTMLElement, hit?: Match): number | undefined {
  clearMatch();
  if (!hit) return;
  const block = hit.reply == null ? turn.querySelector('.bubble') :
    [...turn.querySelectorAll<HTMLElement>('.reply')].find((el) => el.dataset.reply === hit.reply)?.querySelector('.words');
  if (!block) return;
  if (hit.chapter !== undefined) {
    const chapter = hit.chapter >= 0 && block.querySelectorAll(':scope > :is(h2,h3,h4,h5,h6)')[hit.chapter];
    return (chapter || block).getBoundingClientRect().top;
  }
  if (!hit.line.hit) return;
  const index = literalMatches(hit.line.hit).latest(block.textContent ?? '', (hit.fromEnd ?? 0) + 1)[0];
  if (index === undefined) return block.getBoundingClientRect().top;
  const end = index + hit.line.hit.length;
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let from = 0;
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const to = from + (node.textContent?.length ?? 0);
    if (index >= from && index < to) range.setStart(node, index - from);
    if (end > from && end <= to) {
      range.setEnd(node, end - from);
      if (CSS.highlights && typeof Highlight !== 'undefined') CSS.highlights.set('found-in-turn', new Highlight(range));
      return range.getBoundingClientRect().top;
    }
    from = to;
  }
}
