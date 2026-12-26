import { expect, it } from 'vitest';
import { chatDoodles, CHAT_WALLPAPER_TILE } from './wallpaper';

it('keeps the native wallpaper tile and its eight independent marks', () => {
  expect(CHAT_WALLPAPER_TILE).toBe(132);
  expect(new Set(chatDoodles.map(({ transform }) => transform)).size).toBe(8);
  for (const { transform, d } of chatDoodles) {
    expect(transform).toMatch(/^translate\(\d+ \d+\)( rotate\(-?\d+\))?$/);
    expect(d).toMatch(/^M[\d. \-MaClHVhvlZz]+$/);
  }
});
