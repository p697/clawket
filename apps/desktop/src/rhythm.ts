import { THREAD_TIME_GAP_MS } from '../../mobile/src/screens/Thread/timestamps';
import type { HistoryMessage } from './model';

/** The last local day and spoken time seen while walking a timeline. */
export type TimeCursor = { day: string; time: number };

/**
 * As on mobile, a quiet time line marks a new local day and three minutes of
 * silence. Tool steps and boundaries never start or restart the silence.
 * Advances the cursor past the row.
 */
export function timeLineBefore(
  cursor: TimeCursor,
  row: Pick<HistoryMessage, 'role' | 'boundary' | 'timestampMs'>,
  day: string,
): boolean {
  const at = row.timestampMs;
  const said = !row.boundary && row.role !== 'tool' && !!at;
  const show = !!at && ((!!day && day !== cursor.day) || (said && at - cursor.time >= THREAD_TIME_GAP_MS));
  if (day) cursor.day = day;
  if (said) cursor.time = at!;
  return show;
}
