import type { End } from './limits';
import type { Platform, Verdict } from './provider';

/**
 * Everything this Worker writes down: one of these words, and for a device that left the class of
 * its traffic. It goes to a dataset that stores what it is given and the time. A log line would not
 * do: Cloudflare stores the request's URL and the room's object id beside it. So no file here
 * uses `console`, and no other file counts.
 */
export type Count =
  | 'upgrade.limited'
  | 'room.new' | 'room.refused' | 'room.deleted' | 'room.restarted'
  | 'computer.proven' | `computer.${End | 'left'}`
  | 'device.joined' | 'device.kept' | `device.${End | 'left'}`
  | `act.${'answered' | 'away' | 'bad' | 'late' | 'limited' | 'unknown'}`
  /** What Apple and Google said is counted for each of them, everything before that together. */
  | `push.${'bad' | 'early' | 'limited'}` | `${Platform}.${Verdict}`
  | 'failed';

type Traffic = 'under 1 MB' | 'under 16 MB' | 'under 64 MB' | 'more';

const MB = 1024 * 1024;

export function trafficOf(bytes: number): Traffic {
  if (bytes < MB) return 'under 1 MB';
  if (bytes < 16 * MB) return 'under 16 MB';
  return bytes < 64 * MB ? 'under 64 MB' : 'more';
}

export function count(counts: AnalyticsEngineDataset, what: Count, traffic?: Traffic): void {
  counts.writeDataPoint({ indexes: [what], blobs: traffic ? [traffic] : [] });
}
