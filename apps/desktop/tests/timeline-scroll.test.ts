import { expect, it } from 'vitest';
import { following, preserveReadingPosition, TimelineScroll } from '../src/timeline-scroll';

const view = (scrollTop: number) => ({ scrollTop, clientHeight: 500, scrollHeight: 1500 });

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
