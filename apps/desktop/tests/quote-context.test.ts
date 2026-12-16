// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { quoteTop, TimelineScroll } from '../src/timeline-scroll';
import { findInTimeline, visibleText } from '../src/visible-text';

it('holds an edited quote still when a compact guest toolbar opens and closes', () => {
  const area = document.createElement('div');
  area.innerHTML = '<article><button>Check</button></article>';
  const article = area.firstElementChild as HTMLElement;
  const button = area.querySelector('button')!;
  let header = 131;
  Object.defineProperties(area, {
    clientHeight: { get: () => 466 - header },
    getBoundingClientRect: { value: () => ({ top: header }) },
  });
  Object.defineProperties(article, { offsetParent: { value: area }, offsetTop: { value: 1640 } });
  Object.defineProperties(button, {
    offsetParent: { value: article }, offsetTop: { value: 21 }, offsetHeight: { value: 48 },
    getBoundingClientRect: { value: () => ({ top: 321 }) }, // still moving
  });
  const scroll = new TimelineScroll();
  area.scrollTop = 1483;
  const y = quoteTop(button, area);
  expect(y).toBe(309);
  header += 36;
  scroll.placeQuote(area, button, y);
  expect(quoteTop(button, area)).toBe(y);
  expect(scroll.atPosition(area)).toBe(true);
  header -= 36;
  scroll.placeQuote(area, button, y);
  expect(area.scrollTop).toBe(1483);
  scroll.placeQuote(area, button, 110);
  expect(quoteTop(button, area)).toBe(header);
  scroll.placeQuote(area, button, 447);
  expect(quoteTop(button, area)).toBe(418);
});

it('looks back in the live chat without indexing quote copies, commands or later messages', () => {
  const area = document.createElement('div');
  area.innerHTML = `
    <article data-at="4" class="reply"><div class="bubble"><p>North <em>gate</em>.</p></div></article>
    <article data-at="5" class="mine"><div class="bubble"><blockquote class="sentQuote">North gate</blockquote><span>The north gate opens at noon.</span></div></article>
    <article data-at="6" class="reply"><div class="bubble" data-live>North gate</div></article>
    <article data-at="7" class="reply"><div class="bubble" hidden>North gate</div></article>
    <article data-at="8" class="mine"><div class="bubble"><blockquote class="sentQuote"><button>Find</button>North gate</blockquote><span>North gate?</span></div></article>
    <article data-at="9" class="reply"><div class="bubble">North gate again.</div></article>
  `;
  const button = area.querySelector('button')!;
  const earlier = () => findInTimeline(area, 'North gate', button).hits.map(hit => hit.range.toString());
  expect(earlier()).toEqual(['north gate', 'North gate']);
  expect(findInTimeline(area, 'North gate').hits).toHaveLength(6);
  expect(visibleText(button.parentNode!)).toBe('North gate');
  area.insertAdjacentHTML('afterbegin', '<article data-at="1" class="mine"><div class="bubble">NORTH GATE</div></article>');
  expect(earlier()).toEqual(['north gate', 'North gate', 'NORTH GATE']);
  button.replaceWith(button.cloneNode());
  expect(earlier()).toEqual([]);
});
