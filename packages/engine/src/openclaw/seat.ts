import type { Member, Seat, Text } from '@clawket/inbox';
import type { Trouble } from './wire';

type Standing = Pick<Seat, 'note' | 'state' | 'tip'>;

const OPEN: Text = { say: 'tip.openclaw.open' };
const TROUBLES: Record<Trouble, Standing> = {
  absent: { state: 'absent', note: { say: 'seat.absent' }, tip: { say: 'tip.whenInstalled' } },
  closed: { state: 'offline', note: { say: 'seat.closed' }, tip: OPEN },
  starting: { state: 'connecting', note: { say: 'seat.connecting' } },
  denied: { state: 'denied', note: { say: 'seat.notAllowed' }, tip: { say: 'tip.openclaw.allowDevice' } },
  auth: { state: 'denied', note: { say: 'seat.notAllowed' } },
  old: { state: 'outdated', note: { say: 'seat.other' } },
  failed: { state: 'failed', note: { say: 'seat.other' } },
};

export interface SeatFacts {
  /** Undefined before the first answer, and while a lost connection is given a moment to come back. */
  trouble?: Trouble;
  ready?: { version?: string; members: Member[]; pairing: number };
}

export function seatOf({ ready, trouble }: SeatFacts): Seat {
  const standing: Standing = ready
    ? {
        state: 'ready',
        note: ready.version ? { say: 'seat.connected', with: { version: ready.version } } : { say: 'seat.online' },
        // Clawket allows no device by itself. The user is told that some wait.
        ...(ready.pairing > 0 ? { tip: { say: 'tip.pairRequests', with: { count: ready.pairing } } } : {}),
      }
    : TROUBLES[trouble ?? 'starting'];
  return {
    id: 'openclaw',
    name: 'OpenClaw',
    ...standing,
    ...(ready ? { members: ready.members } : {}),
    place: 'person',
    takes: { images: true, files: true },
    may: ['rename', 'model', 'reset'],
    models: 'each',
  };
}
