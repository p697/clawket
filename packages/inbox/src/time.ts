/*
 * Points in time in the user's language, with the clock that language uses. For the page and the engine.
 * The phone's own JavaScript has no `Intl.RelativeTimeFormat`, so the 3.x clients keep `time-rhythm.ts`.
 */
import { localDayNumber } from './time-rhythm';

/** Every text can stand inside a sentence. A heading capitalizes it itself. */
export interface Times {
  /** "3:05 PM", "15:05" */
  clock(at: number): string;
  /** "Fri" */
  weekday(at: number): string;
  /** "today", "yesterday", "Fri", "Dec 4", "Dec 2025" */
  dayName(at: number): string;
  /** As short as a row needs it: "now", "3 min", the clock today, the day before that. Nothing for 0, a time nobody knows. */
  when(at: number): string;
  /** A time to come: "today 3:05 PM", "tomorrow 3:05 PM", "Fri 3:05 PM", "Jan 4 3:05 PM" */
  until(at: number): string;
}

const MINUTE = 60_000;

export function createTimes(language: string, now: () => number = Date.now): Times {
  const format = (options: Intl.DateTimeFormatOptions) => {
    const formatter = new Intl.DateTimeFormat(language, options);
    return (at: number) => formatter.format(at);
  };
  const clock = format({ hour: 'numeric', minute: '2-digit' });
  const weekday = format({ weekday: 'short' });
  const date = format({ month: 'short', day: 'numeric' });
  const month = format({ year: 'numeric', month: 'short' });
  const days = new Intl.RelativeTimeFormat(language, { numeric: 'auto' });
  const seconds = new Intl.RelativeTimeFormat(language, { numeric: 'auto', style: 'short' });
  const unit = new Intl.NumberFormat(language, { style: 'unit', unit: 'minute', unitDisplay: 'short' });
  // Always a space between the number and its unit: Chinese has none of its own here.
  const minutes = (count: number) =>
    unit.formatToParts(count).filter(({ type }) => type !== 'literal').map(({ value }) => value).join('\u00a0');
  const daysAgo = (at: number) => localDayNumber(now()) - localDayNumber(at);

  const dayName = (at: number): string => {
    // The clock of another computer may be a little ahead.
    const ago = Math.max(0, daysAgo(at));
    if (ago < 2) return days.format(-ago, 'day');
    if (ago < 7) return weekday(at);
    return (new Date(at).getFullYear() === new Date(now()).getFullYear() ? date : month)(at);
  };
  return {
    clock,
    weekday,
    dayName,
    when(at) {
      if (!at) return '';
      const ago = Math.floor((now() - at) / MINUTE);
      if (ago < 1) return seconds.format(0, 'second');
      if (ago < 60) return minutes(ago);
      return daysAgo(at) < 1 ? clock(at) : dayName(at);
    },
    until(at) {
      const ahead = Math.max(0, -daysAgo(at));
      return `${ahead < 2 ? days.format(ahead, 'day') : (ahead < 7 ? weekday : date)(at)} ${clock(at)}`;
    },
  };
}
