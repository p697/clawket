/** One tile of the built-in wallpaper, shared by native and browser SVG. */
export const CHAT_WALLPAPER_TILE = 132;
export const CHAT_WALLPAPER_STROKE = 1.4;
export const chatDoodles = [
  { transform: 'translate(10 12) rotate(-12)', d: 'M4 12a5 4 0 1 0 10 0a5 4 0 1 0 -10 0Z M1.8 6.5a1.7 1.7 0 1 0 3.4 0a1.7 1.7 0 1 0 -3.4 0Z M5.3 3.3a1.7 1.7 0 1 0 3.4 0a1.7 1.7 0 1 0 -3.4 0Z M9.3 3.3a1.7 1.7 0 1 0 3.4 0a1.7 1.7 0 1 0 -3.4 0Z M12.8 6.5a1.7 1.7 0 1 0 3.4 0a1.7 1.7 0 1 0 -3.4 0Z' },
  { transform: 'translate(70 8)', d: 'M9 0C9.8 5 13 8.2 18 9C13 9.8 9.8 13 9 18C8.2 13 5 9.8 0 9C5 8.2 8.2 5 9 0Z' },
  { transform: 'translate(104 46) rotate(8)', d: 'M2 4l5 5-5 5 M10 15h7' },
  { transform: 'translate(38 56)', d: 'M1 9a8 8 0 1 0 16 0a8 8 0 1 0 -16 0Z M9 4.5V9l3 2' },
  { transform: 'translate(8 92) rotate(-6)', d: 'M3 3h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H9l-4 3v-3H3a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z' },
  { transform: 'translate(76 90) rotate(14)', d: 'M6 3L1 9l5 6 M14 3l5 6-5 6' },
  { transform: 'translate(112 106)', d: 'M1.5 4a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0 -5 0Z' },
  { transform: 'translate(52 118)', d: 'M4 0C4.4 2.3 5.7 3.6 8 4C5.7 4.4 4.4 5.7 4 8C3.6 5.7 2.3 4.4 0 4C2.3 3.6 3.6 2.3 4 0Z' },
] as const;
