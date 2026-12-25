import type { End } from './limits';

/**
 * Everything this Worker writes to its log: one of these words, and for a device that left the
 * class of its traffic. There is no field for anything else, and no other file may use `console`.
 */
type Count =
  | 'room.new' | 'room.refused' | 'room.deleted'
  | 'computer.proven' | `computer.${End | 'left'}`
  | 'device.joined' | 'device.kept' | `device.${End | 'left'}`
  | `act.${'answered' | 'away' | 'bad' | 'late' | 'limited' | 'unknown'}`
  | 'failed';

type Traffic = 'under 1 MB' | 'under 16 MB' | 'under 64 MB' | 'more';

const MB = 1024 * 1024;

export function trafficOf(bytes: number): Traffic {
  if (bytes < MB) return 'under 1 MB';
  if (bytes < 16 * MB) return 'under 16 MB';
  return bytes < 64 * MB ? 'under 64 MB' : 'more';
}

export function count(what: Count, traffic?: Traffic): void {
  console.log(JSON.stringify({ link: what, ...(traffic ? { traffic } : {}) }));
}
