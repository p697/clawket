import { type Catalog, createTimes, createWord, type Say, type Text } from '@clawket/inbox';
import type english from '../locales/en.json';

type Form = 'zero' | 'one' | 'two' | 'few' | 'many' | 'other';
/** A phrase of the page. The plural forms of one phrase share its name. */
export type Phrase = keyof typeof english extends infer Key ? (Key extends `${infer Name}_${Form}` ? Name : Key) : never;

let word = createWord([]);
/** Points in time as the user writes them. */
export let times = createTimes('en');
export let spoken = 'en';

/** The page is drawn again from its root afterwards, so no component has to watch the language. */
export function speak(catalog: Catalog): void {
  word = createWord([catalog]);
  times = createTimes(catalog.language);
  spoken = catalog.language;
}

/** What a source sent, in words. */
export const say = (text: Text | undefined): string => word(text);

export const t = (name: Phrase, fill?: Say['with']): string => word({ say: name, with: fill });

/** A moment that has passed, with its day. */
export const moment = (at: number): string => `${times.dayName(at)} ${times.clock(at)}`;
/** 52 as "52%", "%52" or "52 %". */
export const percent = (value: number): string => new Intl.NumberFormat(spoken, { style: 'percent' }).format(value / 100);
/** "a, b and c" */
export const listed = (names: readonly string[]): string => new Intl.ListFormat(spoken, { type: 'conjunction' }).format(names);

/** A day that starts a line. Many languages write "today" small. */
export function dayHeading(at: number): string {
  const day = times.dayName(at);
  return day.charAt(0).toLocaleUpperCase(spoken) + day.slice(1);
}
