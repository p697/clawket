import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { isNonce, readFields } from '../home';
import { writeWhole } from '../store/files';

const HANDOVER = 'handover.json';
const LASTS = 15_000;

/** Written by an engine that makes room, before it lets go of the lock. `nonce` is its own. */
export const announceHandover = (home: string, nonce: string, now = Date.now()): void =>
  writeWhole(join(home, HANDOVER), JSON.stringify({ v: 1, nonce, until: now + LASTS }));

/**
 * Whether a starter has to leave the folder to somebody else. `after` is the engine it asked to leave: that is
 * the one it may follow. A time further away than any handover lasts comes from a clock that was changed.
 */
export function isPromised(home: string, after?: string, now = Date.now()): boolean {
  const data = readFields(join(home, HANDOVER));
  if (!data || !isNonce(data.nonce) || data.nonce === after || typeof data.until !== 'number') return false;
  return data.until > now && data.until <= now + LASTS;
}

export const endHandover = (home: string): void => rmSync(join(home, HANDOVER), { force: true });
