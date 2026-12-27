/**
 * Runs in the page. Looks at every text on screen and says which are cut off or run out of their box.
 * It must not use anything from outside its own body.
 */
export function inspect() {
  // Names and sentences of people and Agents may end in "…". Words of ours never may.
  const CUT = '.l1 b, .l2, .where, .ttl h2, .ttl p';
  const problems = new Set();
  let texts = 0;
  const wide = document.documentElement.scrollWidth - window.innerWidth;
  if (wide > 0) problems.add(`the page is ${wide} px too wide`);
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const { currentNode: node } = walker;
    const own = node.parentElement;
    if (!node.data.trim() || !own.checkVisibility({ visibilityProperty: true })) continue;
    texts += 1;
    const range = document.createRange();
    range.selectNodeContents(node);
    const text = range.getBoundingClientRect();
    // A font's own box is a little taller than what it draws.
    const { fontSize, whiteSpace } = getComputedStyle(own);
    const slack = 1 + parseFloat(fontSize) * 0.12;
    // Where spaces are kept, the one at the end of a line hangs outside.
    const hangs = 1 + (whiteSpace === 'pre-wrap' ? parseFloat(fontSize) * 0.35 : 0);
    const say = (what) => problems.add(`"${node.data.trim().slice(0, 40)}" ${what}`);
    const cutOnPurpose = own.closest(CUT);
    let [sideways, upright] = [!cutOnPurpose, !cutOnPurpose];
    for (let box = own; box && box !== document.body; box = box.parentElement) {
      const style = getComputedStyle(box);
      if (style.display.startsWith('inline') && box !== own) continue;
      const edge = box.getBoundingClientRect();
      const [scrollsX, scrollsY] = [style.overflowX, style.overflowY].map((value) => value === 'auto' || value === 'scroll');
      // A row that was swiped lies halfway outside of its box.
      if (scrollsX || box.matches('.rowBox')) sideways = false;
      if (sideways && (text.left < edge.left - hangs || text.right > edge.right + hangs)) {
        say(`runs out of ${box.className || box.localName} by ${Math.round(Math.max(edge.left - text.left, text.right - edge.right))} px`);
        sideways = false;
      }
      if (scrollsY) upright = false;
      if (upright && style.overflowY !== 'visible' && (text.top < edge.top - slack || text.bottom > edge.bottom + slack)) {
        say(`is cut off by ${box.className || box.localName}`);
        upright = false;
      }
      // The names that end in "…" must still fit upright.
      if (box === cutOnPurpose && !box.matches('.l2')) {
        // Range includes the invisible lines after a CSS ellipsis. Measure the first two rendered lines.
        const lines = box.matches('.ttl h2') && style.webkitLineClamp === '2' ? 2 : 0;
        const bottom = lines ? Math.max(...Array.from(range.getClientRects())
          .filter(rect => rect.top < text.top + (lines - 0.5) * parseFloat(style.lineHeight))
          .map(rect => rect.bottom), text.top) : text.bottom;
        if (text.top >= edge.top - slack && bottom <= edge.bottom + slack) continue;
        say('is cut off above or below');
      }
    }
  }
  const thumb = document.querySelector('.thumb')?.getBoundingClientRect();
  const chosen = document.querySelector('.home:not(.behind *) [aria-selected=true]')?.getBoundingClientRect();
  if (thumb && chosen && Math.abs(thumb.left - chosen.left) + Math.abs(thumb.width - chosen.width) > 2) {
    problems.add(`the thumb is ${Math.round(thumb.left - chosen.left)} px away from its tab`);
  }
  // What scrolls sideways was left out above, but a tab that has to be looked for is not found.
  for (const tab of document.querySelectorAll('.home:not(.behind *) [role=tab]')) {
    const [own, list] = [tab, tab.parentElement].map((box) => box.getBoundingClientRect());
    const out = Math.max(list.left - own.left, own.right - list.right, own.right - window.innerWidth, -own.left);
    if (out > 1) problems.add(`the tab "${tab.innerText}" is ${Math.round(out)} px out of sight`);
  }
  return { texts, problems: [...problems] };
}
