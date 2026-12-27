/* What a turn did, in the words of the 4.0 catalog. How a receipt is put together stays in `turn-model.ts`. */
import type { createWord, Say } from './say';
import { formatElapsedLabel, formatSpan, receiptText, systemEventLabel, totalStepsLabel, WORK_PHRASES, type Translate } from './turn-model';
import type { Receipt, SystemEvent } from './types';

type Word = ReturnType<typeof createWord>;

/** The code of each phrase of `turn-model.ts`, whose names are the English texts of the phone's catalog. */
export const RECEIPT_CODES: ReadonlyMap<string, string> = new Map([
  ...Object.entries(WORK_PHRASES).flatMap(([kind, [one, many]]): [string, string][] => [
    [one, `work.${kind}`],
    [many, `work.${kind}Many`],
  ]),
  ['{{first}}, {{second}}', 'work.twoKinds'],
  ['{{phrase}}, {{count}} steps in all', 'work.manyKinds'],
  ['1 step failed', 'work.failed'],
  ['{{count}} steps failed', 'work.failedMany'],
  ['1 step', 'work.step'],
  ['{{count}} steps', 'work.stepMany'],
  ['Elapsed {{time}}', 'work.elapsed'],
  ['Worked {{time}}', 'work.time'],
  ['{{count}} s', 'work.seconds'],
  ['{{minutes}} min {{seconds}} s', 'work.minutes'],
  ['{{hours}} h {{minutes}} min', 'work.hours'],
  ['Earlier steps are in older messages', 'work.earlier'],
  ['System event', 'work.event'],
  ['System message', 'work.systemMessage'],
  ['The Agent carried on after the Gateway restarted', 'work.gatewayRestart'],
]);

const translate = (word: Word): Translate => (key, options) =>
  word({ say: RECEIPT_CODES.get(key) ?? 'work.other', with: options as Say['with'] });

/** `time: false` where the duration stands elsewhere. What failed comes apart, because it is drawn in another color. */
export const wordReceipt = (receipt: Receipt, word: Word, { time }: { time: boolean }): Readonly<{ text: string; failed: string }> =>
  receiptText(receipt, translate(word), time);

/** A request pauses the work. Only its total and the elapsed time still belong on screen. */
export function wordProgress(steps: number, ms: number, word: Word): string {
  const t = translate(word);
  return [totalStepsLabel(steps, t), formatElapsedLabel(ms, t)].filter(Boolean).join(' · ');
}

/** What stands in the work record where the Gateway itself wrote to the Agent. */
export const wordEvent = (event: SystemEvent, word: Word): string => systemEventLabel(event, translate(word));

/** "38 s", "2 min 40 s", "1 h 5 min". */
export const spell = (ms: number, word: Word): string => formatSpan(ms, translate(word));
