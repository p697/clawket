import { expect, it } from 'vitest';
import { dividedSpace, panes } from './layout';

it.each([
  ['desktop', 759.5, 1, 1],
  ['desktop', 760, 1, 2],
  ['web', 760, 1.6, 2],
  ['phone', 839, 1, 1],
  ['phone', 840, 1, 2],
  ['phone', 840, 0.85, 2],
  ['phone', 1024, 1.4, 2],
  ['phone', 1024, 1.5, 1],
  ['phone', 760, 1, 1],
] as const)('%s, %d px, text %d: %d', (kind, width, textScale, expected) => {
  expect(panes({ kind, width, textScale })).toBe(expected);
});

const book = { width: 951, height: 669, axis: 'x', start: 455.5, end: 495.5 } as const;
const safe = { top: 0, left: 0, right: 84, bottom: 34 };

it('keeps the system bar and the fold physical when the list changes sides', () => {
  const panel = { ...safe, right: 495.5 };
  expect(dividedSpace(951, 669, safe, book, false)).toEqual({ panel, columns: { leading: 455.5, gap: 40, trailing: 371.5 } });
  expect(dividedSpace(951, 669, safe, book, true)).toEqual({ panel, columns: { leading: 371.5, gap: 40, trailing: 455.5 } });
  expect(dividedSpace(951, 669, safe, book, false, 550)?.panel).toEqual({ ...safe, left: 495.5 });
  expect(dividedSpace(951, 669, { ...safe, right: 0, left: 84 }, book, false)?.panel.left).toBe(495.5);
});

it('keeps a tabletop panel entirely above the fold and discards stale or unusable bands', () => {
  const desk = { ...book, width: 669, height: 951, axis: 'y' } as const;
  expect(dividedSpace(669, 951, safe, desk, true)).toEqual({ panel: { ...safe, bottom: 495.5 } });
  for (const wrong of [undefined, desk, { ...book, height: 671 }, { ...book, start: NaN },
    { ...book, end: Infinity }, { ...book, start: 500 }, { ...book, end: 600 }]) {
    expect(dividedSpace(951, 669, safe, wrong, false)).toBeUndefined();
  }
});
