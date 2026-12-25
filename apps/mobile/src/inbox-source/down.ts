import type { DownWhy } from '@clawket/inbox';

import type { ConnectionStanding } from '../connection';

interface Known {
  /** It may still come up by itself. */
  early: boolean;
  /** Its Bridge is too old. */
  isOld: boolean;
  online: boolean;
  /** Its socket is open. */
  isOpen: boolean;
}

/** Why the page cannot use a connection. */
export function whyDown(standing: ConnectionStanding, { early, isOld, isOpen, online }: Known): DownWhy {
  switch (standing) {
    case 'removed':
    case 'paused':
      return standing;
    case 'needs-user':
      return 'needs-you';
    case 'locked':
      return 'unwatched';
    default:
  }
  if (early) return 'starting';
  if (isOld) return 'old-computer';
  if (!online) return 'net';
  return !isOpen && standing === 'open' ? 'unwatched' : 'away';
}
