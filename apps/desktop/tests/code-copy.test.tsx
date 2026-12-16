// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Prose } from '../src/elements';
import { findInTimeline } from '../src/visible-text';

const write = vi.fn();
const source = 'const tag = "<a> & #1";\n\treturn tag;  ';
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('navigator', { clipboard: { writeText: write } });
  write.mockReset().mockResolvedValue(undefined);
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const mount = (text = source, language = 'typescript') => act(() => {
  const body = `[Notes](https://example.invalid/title)\n\n~~~${language}\n${text}\n~~~\n\n~~~txt\nOther\n~~~`;
  root.render(<article className="reply" data-at="1"><div className="bubble"><Prose text={body} /></div></article>);
});
const button = () => document.querySelector<HTMLButtonElement>('.codeBar button')!;
const tap = () => act(async () => { button().click(); });
const matches = (text: string) => findInTimeline(document.body, text).hits.length;

it('copies only this block, preserving indents and whitespace, without adding controls to search', async () => {
  mount();
  expect(button().getAttribute('aria-label')).toBe('复制代码');
  await tap();
  expect(write).toHaveBeenCalledExactlyOnceWith(source);
  expect(button().getAttribute('aria-label')).toBe('已复制代码');
  expect(matches('已复制')).toBe(0);
  expect(matches('example.invalid')).toBe(0);
  expect(matches('return tag')).toBe(1);
});

it('offers manual selection in place without taking an existing selection on clipboard failure', async () => {
  mount();
  const selection = window.getSelection()!;
  selection.selectAllChildren(document.querySelector('p')!);
  write.mockRejectedValueOnce(new Error('denied'));
  await tap();
  expect(selection.toString()).toBe('Notes');
  expect(document.querySelector('[role=status]')?.textContent).toBe('请手动复制');
  expect(matches('请手动复制')).toBe(0);
  expect(button().textContent).toBe('选择代码');
  await tap();
  expect(selection.toString()).toBe(source);
  expect(write).toHaveBeenCalledTimes(1);
  await tap();
  expect(button().textContent).toBe('已复制');
});

it('keeps a long language tag intact and indicates when a malformed tag was shortened', () => {
  const name = 'typescript-production-routes';
  const label = () => document.querySelector('.codeBar > span')!;
  mount(source, name);
  expect(label().textContent).toBe(name);
  expect(label().getAttribute('title')).toBe(name);
  mount(source, 'x'.repeat(500));
  expect(label().textContent).toBe('x'.repeat(80) + '…');
});

it('ignores late permission failures after the rendered code changes', async () => {
  let decline!: () => void;
  write.mockImplementationOnce(() => new Promise((_, reject) => { decline = reject; }));
  mount();
  await tap();
  mount('return updated;');
  await act(async () => decline());
  expect(button().textContent).toBe('复制');
  await tap();
  expect(write).toHaveBeenLastCalledWith('return updated;');
  mount();
  expect(button().textContent).toBe('复制');
});
