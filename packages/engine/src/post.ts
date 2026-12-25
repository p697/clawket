import { innerKey, Refused, splitInner, type Route, type Say, type Text } from '@clawket/inbox';
import type { Accepted } from './accepted';
import type { Attachment, Evidence, Holding, Outbound } from './backend';
import { gone, type Found, type List } from './list';
import { inTime } from './patience';
import type { Routes } from './route';
import type { Runs } from './runs';
import { sees, type Viewer } from './scope';
import type { Shelf } from './shelf';
import type { Message, Queue, Settled } from './store/queue';
import type { State } from './store/state';

/** A message with its sender. */
export type Letter = Message & { at: number };
/** Which way a message takes where the route is this. `wait`: none now. Throws where it must not go. */
export type Way = (route: Route) => 'send' | 'steer' | 'official' | 'wait' | 'quit';

/** Asking who holds a conversation. After that nobody knows. */
const STAND_LIMIT = 8_000;
/** A message waits this long for the one before it, so that it finds the conversation as that one leaves it. */
const TURN_LIMIT = 10_000;
/** After this time nobody can tell whether the Agent has the message. */
const SEND_LIMIT = 120_000;
const EVIDENCE_LIMIT = 6_000;

const appOf = (route: Route): Text => (route.how === 'handover' || route.how === 'official' ? route.app : '');

interface PostParts {
  list: List;
  runs: Runs;
  routes: Routes;
  accepted: Accepted;
  queue: Queue;
  state: State;
  shelf: Shelf;
  /** Something about the messages or the route of a conversation is another now. */
  changed(key: string): void;
  /** A message is with the Agent, or nobody can tell. The conversation is free for the next one. */
  free(key: string): void;
}

/** The one way a user's text takes to an Agent. The callers bring it a receipt. */
export class Post {
  private readonly turns = new Map<string, Promise<unknown>>();

  constructor(private readonly parts: PostParts) {}

  /** One after the other in each conversation, in the order in which they came. */
  async inTurn<T>(key: string, work: () => Promise<T>): Promise<T> {
    const before = this.turns.get(key);
    const mine = (async () => {
      if (before) await inTime(TURN_LIMIT, before).catch(() => {});
      return work();
    })();
    this.turns.set(key, mine);
    try {
      return await mine;
    } finally {
      if (this.turns.get(key) === mine) this.turns.delete(key);
    }
  }

  /** Conversations with a message on its way, its checks included. */
  keys(): string[] {
    return [...this.turns.keys()];
  }

  /** Resolves when no message is on its way, or after a while. */
  async settled(key: string): Promise<void> {
    const last = this.turns.get(key);
    if (last) await inTime(TURN_LIMIT, last).catch(() => {});
  }

  /**
   * Checks everything again, marks the receipt and hands the message over. Undefined: it has to wait, and nothing
   * has been marked. Between the last check and the Agent nothing else can happen.
   */
  async hand(key: string, from: Viewer, letter: Letter, way: Way, mark: () => void): Promise<Settled | undefined> {
    const { list, routes, shelf } = this.parts;
    const files = await Promise.all((letter.files ?? []).map((file) => shelf.load(file)));
    for (let hasQuit = false; ; hasQuit = true) {
      const holding = await this.stand(key);
      const found = list.find(key);
      if (!found || !sees(from, { agent: found.lane.backend.agent, folder: found.row.folder })) throw gone();
      const route = routes.of(from, found, holding);
      const to = way(route);
      if (to === 'wait') return undefined;
      if (to !== 'quit') {
        if (files.length > 0 && route.textOnly) throw new Refused(route.textOnly as Say);
        return this.dispatch(found, letter, files, to, mark);
      }
      // Asked once, and it says it has gone, but something still holds the conversation.
      if (hasQuit) throw new Refused({ say: 'error.appStayed', with: { app: appOf(route) } });
      await this.quit(found, appOf(route));
    }
  }

  private async stand(key: string): Promise<Holding> {
    const found = this.parts.list.find(key);
    if (!found) throw gone();
    const { backend } = found.lane;
    // Its route says why not. Nobody asks an Agent that is not there.
    if (backend.seat.state !== 'ready' || this.parts.routes.isClosing) return found.row.holding;
    return inTime(STAND_LIMIT, backend.stand(found.session)).catch((): Holding => ({ holder: 'unknown' }));
  }

  private async quit({ lane: { backend }, session }: Found, app: Text): Promise<void> {
    if (!backend.quit) throw new Refused({ say: 'error.unsupported' });
    const end = await inTime(TURN_LIMIT * 2, backend.quit(session)).catch(() => 'stayed' as const);
    if (end !== 'gone') throw new Refused({ say: end === 'busy' ? 'error.appBusy' : 'error.appStayed', with: { app } });
  }

  private async dispatch(found: Found, letter: Letter, files: Attachment[], to: 'send' | 'steer' | 'official', mark: () => void): Promise<Settled> {
    const { accepted, routes, runs, shelf } = this.parts;
    const { key } = found;
    const { at, by, device, nonce, skill, text } = letter;
    const run = runs.get(key)?.runId;
    const message = { text, files, nonce, ...(skill ? { skill } : {}) };
    const shown = letter.files?.map((file) => shelf.shown(key, file));
    mark();
    const settled = this.names[to];
    const note = accepted.expect(key, { device, nonce, text, at, ...(by ? { by } : {}), ...(shown?.length ? { files: shown } : {}) }, settled, to === 'steer' ? run : undefined);
    routes.busy.add(key);
    this.parts.changed(key);
    try {
      const answered = await inTime(SEND_LIMIT, this.call(found, to, message, run));
      if (answered?.runId) runs.begin(key, answered.runId);
      note.accepted(answered?.runId);
      // Its run was over before the answer came.
      if (to === 'steer' && runs.get(key)?.runId !== run) accepted.endRun(key, run!);
      this.arrived(found, text);
      return settled;
    } catch (error) {
      note.refused();
      // What waits was written to follow this one, so the user decides about it.
      this.parts.queue.hold(key);
      throw error;
    } finally {
      routes.busy.delete(key);
      this.parts.changed(key);
      this.parts.free(key);
    }
  }

  private readonly names = { send: 'sent', steer: 'steered', official: 'official' } as const;

  private call({ lane: { backend }, session }: Found, to: 'send' | 'steer' | 'official', message: Outbound, run?: string): Promise<{ runId?: string } | void> {
    if (to === 'send') return backend.send(session, message);
    if (to === 'steer' && backend.steer && run) return backend.steer(session, run, message);
    if (to === 'official' && backend.enqueue) return backend.enqueue(session, message);
    throw new Refused({ say: 'error.unsupported' });
  }

  /** What was before is answered now, whatever the list still says. */
  private arrived({ key, lane, session }: Found, text: string): void {
    const { list, state } = this.parts;
    lane.touch(session);
    list.verdicts.tell(key, { prompt: text });
    state.forgive(key);
  }

  /** What the Agent's records say about a message. Rejects when they cannot tell. */
  async evidence({ key, agent }: { key?: string; agent: string }, nonce: string): Promise<{ key: string; to: Evidence['to'] } | undefined> {
    const lane = this.parts.list.lanes.get(agent);
    if (lane?.backend.seat.state !== 'ready') throw new Refused({ say: 'error.offline' });
    const found = await inTime(EVIDENCE_LIMIT, lane.backend.evidence(nonce, key === undefined ? undefined : splitInner(key)?.session));
    return found && { key: innerKey(agent, found.session), to: found.to };
  }
}

/** Why a message cannot go this way. */
export function refusal(route: Route): Refused {
  if (route.how === 'handover') return new Refused({ say: 'route.askFirst', with: { app: route.app } });
  const why = route.how === 'no' ? route.why : '';
  return new Refused(typeof why === 'string' ? { say: 'route.other' } : why);
}
