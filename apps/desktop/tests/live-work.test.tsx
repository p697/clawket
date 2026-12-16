// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { HistoryMessage } from '../src/model';
import { buildTurns } from '../src/work';
import { LiveWork } from '../src/work-record';

const start = 1_700_000_000_000;
const prompt: HistoryMessage = { id: 'start', role: 'user', text: '整理报名表', timestampMs: start };
const reply: HistoryMessage = { id: 'reply', role: 'assistant', text: '有三条重复记录。', timestampMs: start + 500 };
const step: HistoryMessage = {
  id: 'step',
  role: 'tool',
  text: '',
  tool: { name: 'read', input: { path: 'list.csv' }, status: 'running' },
  timestampMs: start + 700,
};

let root: Root;
const open = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(start);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.body.appendChild(document.createElement('div')));
  open.mockClear();
});

afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function show(all: HistoryMessage[], waiting = false, expanded = false) {
  const [turn] = buildTurns(all, true);
  act(() => root.render(
    <LiveWork all={all} turn={turn} waiting={waiting} sending={false} open={open} expanded={expanded} />,
  ));
}

const timer = () => document.querySelector('[role="timer"]');
const status = () => document.querySelector('[role="status"]');
const record = () => document.querySelector('button[aria-label="查看工作记录"]') as HTMLButtonElement;

it('keeps elapsed time outside the live status and shows no action until a step exists', () => {
  show([prompt]);
  expect(document.querySelector('button')).toBeNull();
  expect(status()?.textContent).toBe('正在处理');
  expect(status()?.closest('.liveWork.plain')).toBeTruthy();
  expect(document.querySelector('.l1')).toBeNull();
  expect(timer()).toBeNull();
  act(() => { vi.advanceTimersByTime(1_000); });
  expect(timer()?.textContent).toBe('已用 0:01');
  expect(status()?.contains(timer())).toBe(false);
  act(() => { vi.advanceTimersByTime(1_000); });
  expect(timer()?.textContent).toBe('已用 0:02');
  expect(status()?.textContent).toBe('正在处理');
});

it('keeps space for a thought and returns to one line when only progress remains', () => {
  act(() => root.render(<LiveWork all={[prompt]} waiting={false} sending={false} thought="整理中" />));
  expect(document.querySelector('.liveWork.plain')).toBeNull();
  expect(document.querySelector('.l1')?.textContent).toBe('整理中');
  act(() => root.render(<LiveWork all={[prompt]} waiting={false} sending />));
  expect(document.querySelector('.liveWork.plain.sending')?.textContent).toBe('正在发送');
});

it('lets an actionable request or the remote device hint stand alone without losing folded narration', () => {
  vi.setSystemTime(start + 1_577_000);
  show([prompt, reply]);
  expect(timer()?.textContent).toBe('已用 26:17');
  show([prompt, reply], true);
  expect(document.querySelector('.liveWork')).toBeNull();
  expect(document.body.textContent).toBe('');
  show([prompt, { ...reply, role: 'system', id: 'comment-narration' }], true);
  expect(document.body.textContent).toBe(reply.text);
  expect(status()).toBeNull();
  expect(timer()).toBeNull();
});

it('keeps a real work-record button and stable accessible description through a long wait', () => {
  vi.setSystemTime(start + 3_903_000);
  const all = [prompt, reply, step];
  show(all);
  const button = record();
  expect(button.classList.contains('plain')).toBe(false);
  expect(button.getAttribute('role')).toBeNull();
  expect(button.getAttribute('aria-expanded')).toBe('false');
  expect(button.textContent).toContain('第 1 步');
  expect(button.textContent).toContain('list.csv');
  act(() => button.click());
  expect(open).toHaveBeenCalledOnce();
  show(all, true, true);
  expect(record()).toBe(button);
  expect(button.getAttribute('aria-expanded')).toBe('true');
  expect(button.textContent).toContain('工作记录');
  expect(button.textContent).not.toContain('等你处理');
  expect(button.querySelector('.spin')).toBeNull();
  const description = () => button.getAttribute('aria-describedby')!.split(' ')
    .map(id => document.getElementById(id)!.textContent);
  expect(description()).toEqual([reply.text, '1 步']);
  expect(timer()?.textContent).toBe('已用 1:05:03');
  act(() => { vi.advanceTimersByTime(1_000); });
  expect(timer()?.textContent).toBe('已用 1:05:04');
  expect(description()).toEqual([reply.text, '1 步']);
  expect(open).toHaveBeenCalledOnce();
});

it('distinguishes concurrent work, an earlier step still running and completed work', () => {
  const second = { ...step, id: 'second', tool: { ...step.tool!, input: { path: 'plan.csv' } } };
  const finished = (row: HistoryMessage): HistoryMessage => ({ ...row, tool: { ...row.tool!, status: 'success' } });
  show([prompt, step, second]);
  expect(record().textContent).toContain('同时进行 2 步');
  expect(record().textContent).toContain('plan.csv');
  show([prompt, step, finished(second)]);
  expect(record().textContent).toContain('第 1 步');
  expect(record().textContent).toContain('list.csv');
  show([prompt, finished(step), finished(second)]);
  expect(record().textContent).toContain('2 步');
  expect(record().textContent).not.toContain('第 2 步');
});

it('compresses a waiting record with no narration while keeping its steps reachable', () => {
  show([prompt, step], true);
  expect(record().querySelector('.l1')).toBeNull();
  expect(record().textContent).toContain('1 步');
  expect(timer()).toBeNull();
  expect(status()).toBeNull();
  act(() => record().click());
  expect(open).toHaveBeenCalledOnce();
});
