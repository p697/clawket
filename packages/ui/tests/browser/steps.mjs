// What the checks of the list and of its computers share: one step at a time, and where things are on the page.
import assert from 'node:assert/strict';
import { openPage, taken, waitFor } from './page.mjs';

export const TABS = ['mine', 'working', 'all'];
export const tab = (name) => `[data-tab=${name}]`;
export const row = (key) => `.row[data-key$="${key}"]`;
let steps = 0;
export const stepsDone = () => steps;
/** One sentence that has to be true. */
export const same = (found, wanted, what) => {
  steps += 1;
  assert.deepEqual(found, wanted, what);
};

export const keysOf = (page) => page.run(() => [...document.querySelectorAll('.rowBox[data-id] > .row')].map((one) => one.dataset.key));
export const title = (page) => page.run(() => document.querySelector('h1').textContent);
export const chosen = (page) => page.run(() => document.querySelector('[role=tab][aria-selected=true]').dataset.tab);
export const heard = (page, kind) => page.run((t) => window.scripted.host.heard.filter((one) => one.t === t), kind);
export const has = (page, selector) => page.run((name) => document.querySelector(name) !== null, selector);
export const boxOf = (page, selector) => page.run((name) => {
  const { bottom, height, left, right, top, width } = document.querySelector(name).getBoundingClientRect();
  return { bottom, height, left, right, top, width, x: left + width / 2, y: top + height / 2 };
}, selector);
/** Taps a menu entry, a button or a project by the words on it. */
export async function choose(page, selector, words) {
  await page.run((name, text) => [...document.querySelectorAll(name)].find((one) => (one.ariaLabel ?? one.innerText).includes(text)).click(), selector, words);
  await page.settle();
}
export const shown = (page) => waitFor(() => has(page, '.right .bubble'), 'the conversation');
export const gone = (page) => waitFor(async () => !(await has(page, '.right')), 'the list');

export async function start(options, { width = 390, touch = true } = {}) {
  const page = await openPage({ width, touch, fingers: touch });
  await page.load('phone-scripted', { kind: touch ? 'phone' : 'web', language: 'en', calm: true, ...options });
  return page;
}

export function finish(page) {
  same(taken(), { foreign: [], complaints: [] }, 'the page complained');
  page.close();
}
