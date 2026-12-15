// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { findInTimeline, visibleText } from '../src/visible-text';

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
