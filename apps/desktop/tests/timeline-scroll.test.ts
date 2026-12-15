import { expect, it } from 'vitest';
import type { HistoryMessage } from '../src/model';
import { withoutDirectiveRows } from '../src/transcript';
import { buildTurns } from '../src/work';
import {
  following,
  hasNewReply,
  preserveReadingPosition,
  TimelineScroll,
  rememberEnd,
  rememberRow,
  returnToRow,
} from '../src/timeline-scroll';

const view = (scrollTop: number) => ({ scrollTop, clientWidth: 800, clientHeight: 500, scrollHeight: 1500 });

it('starts before reaching the oldest row and ignores the movement from inserting a page', () => {
  const scroll = new TimelineScroll();
  scroll.position(view(1000));
  expect(scroll.move(view(1000))).toBeUndefined();
  expect(scroll.move(view(300))).toBeUndefined();
  expect(scroll.move(view(120))).toBe('older');
  scroll.position(view(900));
  expect(scroll.move(view(900))).toBeUndefined();
  expect(scroll.move(view(0))).toBe('older');
  expect(scroll.move(view(-20))).toBeUndefined();
});

it('distinguishes following from returning to the latest row and throttles repeated trips', () => {
  const scroll = new TimelineScroll();
  expect(following(view(900))).toBe(false);
  expect(following(view(950))).toBe(true);
  expect(scroll.move(view(950))).toBeUndefined();
  expect(scroll.move(view(999.5))).toBe('latest');
  expect(scroll.refresh(0)).toBe(true);
  expect(scroll.refresh(200)).toBe(false);
  expect(scroll.refresh(1600)).toBe(true);
  expect(new TimelineScroll().refresh(200)).toBe(true);
});

it('never treats clamping the last row of a short chat as a request for older messages', () => {
  const scroll = new TimelineScroll();
  scroll.position(view(1000));
  expect(scroll.move({ ...view(80.5), scrollHeight: 581 })).toBeUndefined();
  expect(scroll.move({ ...view(60), scrollHeight: 581 })).toBe('older');
  expect(scroll.move({ ...view(0), scrollHeight: 500 })).toBeUndefined();
});

it('recognizes a viewport change before a resize observer has run', () => {
  const scroll = new TimelineScroll();
  scroll.position(view(1000));
  expect(scroll.resized(view(700))).toBe(false);
  const wider = { ...view(100), clientWidth: 960 };
  expect(scroll.resized(wider)).toBe(true);
  scroll.position(wider);
  expect(scroll.resized(wider)).toBe(false);
  expect(scroll.resized({ ...wider, clientHeight: 465 })).toBe(true);
});

it('bounds short and tool-only pages until the reader moves up again', () => {
  const scroll = new TimelineScroll();
  const short = { ...view(0), scrollHeight: 500 };
  expect(scroll.fill({ ...short, clientHeight: 0 })).toBe(false);
  expect(scroll.fill(view(1000))).toBe(false);
  expect(Array.from({ length: 5 }, () => scroll.fill(short))).toEqual([true, true, true, false, false]);
  scroll.position(view(400));
  expect(scroll.move(view(0))).toBe('older');
  expect(scroll.fill(short)).toBe(true);
});

it('resumes at a visible message after paging across a switch without treating a layout adjustment as input', () => {
  const measure = (at: number, top: number, bottom: number) => ({
    dataset: { at: String(at) },
    getBoundingClientRect: () => ({ top, bottom }),
  });
  const area = {
    ...view(340),
    getBoundingClientRect: () => ({ top: 80 }),
    querySelectorAll: () => [measure(0, -20, 70), measure(1, 72, 128)],
    querySelector: (selector: string) => (selector === '[data-at="2"]' ? measure(2, 472, 528) : null),
  } as unknown as HTMLElement;
  const rows = [{ id: 'a' }, { id: 'b' }];
  const mark = rememberRow(area, rows, 'physical');
  expect(mark).toEqual({ top: 340, transcript: 'physical', row: 'b', offset: -8 });
  expect(returnToRow(area, mark, [], true)).toBe(false);
  expect(area.scrollTop).toBe(0);
  expect(returnToRow(area, mark, [{ id: 'new' }, ...rows], true)).toBe(true);
  expect(area.scrollTop).toBe(400);
  const scroll = new TimelineScroll();
  scroll.position(area);
  expect(scroll.atPosition(area)).toBe(true);
  expect(returnToRow(area, mark, [], false)).toBe(true);
  expect(area.scrollTop).toBe(340);
  expect(scroll.atPosition(area)).toBe(false);
});

it('keeps a visible message fixed when new content also appears below it', () => {
  let top = 60;
  const area = { ...view(100), getBoundingClientRect: () => ({ top: 40 }), children: [] as unknown[] };
  const node = {
    getBoundingClientRect: () => ({ top, bottom: top + 100 }),
    matches: () => true,
    parentElement: area,
  };
  area.children.push(node);
  const restore = preserveReadingPosition(area as unknown as HTMLElement);
  top += 400;
  area.scrollHeight += 520;
  restore();
  expect(area.scrollTop).toBe(500);
});

it('uses the height difference if a tool group was replaced while paging', () => {
  const area = { ...view(60), children: [], getBoundingClientRect: () => ({ top: 0 }) };
  const restore = preserveReadingPosition(area as unknown as HTMLElement);
  area.scrollHeight += 230;
  restore();
  expect(area.scrollTop).toBe(290);
});

const prompt: HistoryMessage = { id: 'u', role: 'user', text: 'the plan', idempotencyKey: 'send-1' };
const answer: HistoryMessage = { id: 'a', role: 'assistant', text: 'ready' };
const visible = new Set<number>();

it('keeps the return cue across a send id swap, additional replies and a chat switch', () => {
  const end = rememberEnd([{ ...prompt, id: 'local-send-1' }], visible, 1);
  const first = [prompt, answer];
  const more = first.concat({ ...answer, id: 'another' });
  expect(hasNewReply(end, [prompt], visible, 1)).toBe(false);
  expect(hasNewReply(end, first, visible, 1)).toBe(true);
  expect(hasNewReply(end, more, visible, 1)).toBe(true);
  expect(hasNewReply(rememberEnd(first, visible, 1), more, visible, 1)).toBe(true);
  expect(hasNewReply(rememberEnd(more, visible, 1), more, visible, 1)).toBe(false);
  expect(JSON.stringify(end)).not.toContain(prompt.text);
});

it('requires a known line on the same connection and physical conversation', () => {
  const end = rememberEnd([prompt], visible, 1, 'main');
  const rows = [prompt, answer];
  expect(hasNewReply(undefined, rows, visible, 1, 'main')).toBe(false);
  expect(hasNewReply(end, rows, visible, 2, 'main')).toBe(false);
  expect(hasNewReply(end, rows, visible, 1, 'reset')).toBe(false);
  expect(hasNewReply(end, [answer], visible, 1, 'main')).toBe(false);
  expect(hasNewReply(end, [answer, prompt], visible, 1, 'main')).toBe(false);
  expect(hasNewReply(end, rows, visible, 1, 'main')).toBe(true);
  expect(rememberEnd([{ ...answer, temporaryId: true }], visible, 1)).toBeUndefined();
  expect(hasNewReply(rememberEnd([answer], visible, 1), [{ ...answer, id: 'new-id' }], visible, 1)).toBe(false);
});

it('ignores narration folded by the shared turn model, system rows and empty directives', () => {
  const rows = withoutDirectiveRows([
    prompt,
    { ...answer, text: 'Checking the plan.' },
    { id: 'tool', role: 'tool', text: '', tool: { name: 'read', status: 'running' } },
    { id: 'comment-progress', role: 'system', text: 'Checking' },
    { ...answer, id: 'empty', text: '::browser-complete{}' },
  ]);
  const end = rememberEnd([prompt], visible, 1);
  const folded = new Set(buildTurns(rows, true).flatMap((turn) => turn.folded));
  expect(rememberEnd(rows, folded, 1)).toEqual(end);
  expect(hasNewReply(end, rows, folded, 1)).toBe(false);
  expect(hasNewReply(end, rows.concat({ ...answer, id: 'empty', text: ' ' }), folded, 1)).toBe(false);
  const file: HistoryMessage = {
    id: 'file',
    role: 'assistant',
    text: '',
    attachments: [{ type: 'file', mimeType: 'text/plain', name: 'plan.txt' }],
  };
  expect(hasNewReply(end, rows.concat(file), folded, 1)).toBe(true);
});
