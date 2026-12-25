import { agentFace, routeOf, type Route, type Standing } from '@clawket/inbox';
import type { Asks } from './asks';
import type { Holding } from './backend';
import type { Found } from './list';
import type { Runs } from './runs';
import type { Viewer } from './scope';

/** Gathers what stands between a conversation and a message. `routeOf` decides. */
export class Routes {
  /** Conversations with a message on its way to the Agent. Until it has it, another one could overtake it. */
  readonly busy = new Set<string>();
  /** The engine is leaving. */
  isClosing = false;

  constructor(private readonly runs: Runs, private readonly asks: Asks) {}

  /** `holding`: as `Backend.stand` just told, before anything is sent. Otherwise as the last list had it. */
  of(viewer: Pick<Viewer, 'owner' | 'write'>, { key, lane, row }: Found, holding: Holding = row.holding): Route {
    const { agent, seat } = lane.backend;
    const live = this.live(key, lane.backend.steer !== undefined, row.running === true);
    const { name } = agentFace(agent);
    const standing: Standing = {
      ...holding,
      agent: typeof name === 'string' ? name : agent,
      ...(this.isClosing ? { down: true } : {}),
      ...(seat.state === 'ready' ? {} : { seat: seat.note }),
      ...(viewer.owner || viewer.write ? {} : { viewOnly: true }),
      ...(this.asks.of(key).length > 0 ? { asked: true } : {}),
      ...(live ? { live } : {}),
      ...(row.via ? { channel: row.via.name } : {}),
    };
    return routeOf(standing);
  }

  /** A message has to wait here whoever holds the conversation. The hub knows that by itself. */
  isTaken(key: string): boolean {
    const run = this.runs.get(key);
    return this.busy.has(key) || this.asks.of(key).length > 0 || (run !== undefined && !run.there);
  }

  private live(key: string, canSteer: boolean, isRunning: boolean): Standing['live'] {
    const run = this.runs.get(key);
    if (run) return { steer: canSteer && !run.there && !this.busy.has(key) };
    return isRunning || this.busy.has(key) ? { steer: false } : undefined;
  }
}
