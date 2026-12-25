import { expect, it } from 'vitest';
import { panes } from './layout';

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
