import type { NativePage } from './host';
import type { Text } from './say';
import type { Route } from './types';

/** What a source knows about a conversation the user wants to write in, for the device that asks. */
export interface Standing {
  /** Product name of its Agent. */
  agent: string;
  /** The source is paused, down or needs the user. */
  down?: true;
  /** The Agent's seat is not `ready`: its `Seat.note`. */
  seat?: Text;
  /** The account may not open it. */
  locked?: true;
  /** The device may only look. */
  viewOnly?: true;
  folderGone?: true;
  /**
   * Who else has it open. `unknown`: nobody can tell, or it is only known to take no message.
   * `clawket`: another process of ours. `program`: one without a name we know.
   */
  holder?: 'unknown' | 'clawket' | 'terminal' | 'program' | Holder;
  /** The Agent has a queue that the program holding it reads, named or not, and it takes a message now. */
  queue?: true;
  /** A changed setting or permission was never confirmed. `page`: the native page that does it. */
  unconfirmed?: { page?: NativePage['name'] };
  /** It has an open ask. */
  asked?: true;
  /** A run is live. `steer`: the Agent takes a message during it and the run id is known. */
  live?: { steer: boolean };
  /** It can go on in a copy. */
  branches?: true;
  /** The channel it came from: `Via.name`. */
  channel?: Text;
}

/** A program with a name. */
export interface Holder {
  app: string;
  /** It can be asked to quit, and whether it runs a task. */
  quit?: 'idle' | 'busy';
}

function whileHeld(holder: 'terminal' | 'program' | Holder, now: Standing, copy: { copy?: true }): Route {
  if (now.queue) {
    // The queue is the Agent's own. Where nobody can name the holder, no app is guessed.
    const app = typeof holder === 'string' ? now.agent : holder.app;
    return { how: 'official', app, textOnly: { say: 'error.textOnly', with: { app } } };
  }
  if (holder === 'terminal') return { how: 'no', why: { say: 'route.inTerminal' }, ...copy };
  if (holder === 'program') return { how: 'no', why: { say: 'route.inOtherProgram' }, ...copy };
  const { app, quit } = holder;
  if (quit === 'busy') return { how: 'wait', why: { say: 'route.busyInApp', with: { app } } };
  // Quitting an app is agreed to every time, so no agreement is ever on record.
  if (quit === 'idle') return { how: 'handover', app, cost: 'quit', agreed: false };
  return { how: 'no', why: { say: 'route.openIn', with: { app } }, ...copy };
}

function firstMatch(now: Standing): Route {
  const { agent, holder } = now;
  const copy = now.branches ? { copy: true as const } : {};
  if (now.down) return { how: 'no', why: { say: 'error.offline' } };
  if (now.seat !== undefined) return { how: 'no', why: { say: 'route.offline', with: { agent, why: now.seat } } };
  if (now.locked) return { how: 'no', why: { say: 'error.locked' } };
  if (now.viewOnly) return { how: 'no', why: { say: 'error.viewOnly' } };
  if (now.folderGone) return { how: 'no', why: { say: 'route.folderGone' } };
  if (holder === 'unknown') return { how: 'no', why: { say: 'route.readOnly' }, ...copy };
  if (now.unconfirmed) return { how: 'no', why: { say: 'route.confirmSettings' }, ...now.unconfirmed };
  if (now.asked) return { how: 'wait', why: { say: 'route.answerFirst' } };
  if (holder === 'clawket') return { how: 'wait', why: { say: 'route.busyInClawket' } };
  if (holder) return whileHeld(holder, now, copy);
  if (now.live) return now.live.steer ? { how: 'steer' } : { how: 'wait', why: { say: 'route.afterTurn', with: { agent } } };
  return { how: 'send' };
}

/** The one order of the contract ("Route"): the first row that fits decides, on every source. */
export function routeOf(now: Standing): Route {
  const route = firstMatch(now);
  if (now.channel === undefined || route.how === 'no') return route;
  return { ...route, note: { say: 'route.staysHere', with: { channel: now.channel } } };
}
