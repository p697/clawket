import type { SessionUpdate } from '@clawket/agent-protocol';
import { innerKey, Refused, type Delivered, type Params, type Route, type Say } from '@clawket/inbox';

import {
  canEnqueueMessage,
  createQueuedMessageId,
  createSendNonce,
  getMessageQueueStore,
  nextDeliverableMessage,
  removeQueuedMessage,
  type MessageQueueState,
  type QueuedMessage,
} from '../chat/messageQueue';
import { getSendFiles } from '../chat/send-files';
import { sendRecord } from '../chat/send-ledger';
import type { Errand } from './broker';
import { contain } from './contain';
import type { Post, PostDeps, Posted, Way } from './post';
import { addWaiting, holdWaiting, markSending, pauseAll, putBack, releaseOne, type Letter } from './queue';
import { HANDLED, refuse, UNCERTAIN, UNSUPPORTED, whyNoRoute } from './refusals';
import type { SendReport } from './report';

type HoldReason = Parameters<SendReport['chatQueueHeld']>[0]['reason'];
type Finished = Extract<SessionUpdate, { type: 'run_finished' }>;

/** Reasons that pass by themselves. For any other the user has to do something. */
const PASSES = new Set(['error.offline', 'route.offline', 'route.readOnly']);

export interface RunnerDeps extends Omit<PostDeps, 'posted'> {
  post: Post;
  report: SendReport;
  /** A message that waited could not go. The user may not be looking there. */
  failed: (session: string, why: Say) => void;
  /** A message that waited, or that nobody knew the fate of, has one now. */
  sent: (key: string, nonce: string, to: Delivered) => void;
}

/** A message the Thread kept without a name goes by the one the page knows it by. */
const letterOf = (item: QueuedMessage): Letter => {
  const { held: _, ...free } = item;
  return { ...free, nonce: item.nonce ?? item.id };
};

/** It has gone out already. A Thread takes such a message out of the queue a moment after that. */
export const isUsed = (connectionId: string, { id, nonce = id }: QueuedMessage): boolean => sendRecord(connectionId, nonce) !== undefined;

/**
 * What waits goes out by itself: in order, one for each turn, once the conversation is free. It is the queue
 * the native Thread uses, and while a Thread is there only that one delivers it.
 */
export class QueueRunner {
  /** How many messages of a conversation are in the line of the broker, which can take a while. */
  private readonly inLine = new Map<string, number>();

  constructor(private readonly deps: RunnerDeps) {}

  /** After any change: whatever can go goes. */
  look(): void {
    for (const session of [...getSendFiles().of(this.deps.connectionId).queues.keys()]) this.pump(session);
  }

  pump(session: string): void {
    const { connectionId, post, rows, taken, up } = this.deps;
    const row = up() ? rows.of(session) : undefined;
    if (!row) return;
    const { asks, route } = rows.standing(row);
    // Before anything else, because a message in the line of the broker goes by it as well.
    const told = rows.runTold(row) ?? (asks.length ? '' : undefined);
    if (told !== undefined) taken.met(session, told);
    const item = nextDeliverableMessage(this.read(session));
    if (!item || isUsed(connectionId, item) || this.inLine.has(session) || !post.owns(session)) return;
    // Whatever closes the way during a turn may be settled by its end.
    if (rows.runOf(row) !== undefined) return;
    if (this.isOver(route)) this.fail(session, whyNoRoute(route));
    if (route.how !== 'send') return;
    if (this.mayFollow(session)) void this.deliver(session, row.key, item, 'delivery');
    else this.hold(session, 'preflight_failed');
  }

  /** Nothing goes to Claude because a clock, a list or a new socket says that it could. */
  private mayFollow(session: string): boolean {
    return this.deps.backend !== 'claude-code' || this.deps.taken.hasEndedWell(session);
  }

  /** The user lets one message go. The others stay as they are. */
  release({ key, nonce }: Params<'release'>): void {
    const { connectionId, post, rows } = this.deps;
    const row = post.row(key);
    const { items, sendingId } = this.read(row.session);
    const item = items.find((candidate) => (candidate.nonce ?? candidate.id) === nonce);
    if (!item) {
      const record = sendRecord(connectionId, nonce);
      return refuse(record && record.state !== 'closed' ? UNCERTAIN : HANDLED);
    }
    if (item.id === sendingId || isUsed(connectionId, item)) return refuse(UNCERTAIN);
    const { route } = rows.standing(row);
    if (route.how === 'no' || route.how === 'handover') return refuse(whyNoRoute(route));
    const free = () => this.change(row.session, (state) => releaseOne(state, item.id));
    // It waits for the turn in progress, or for a Thread that delivers it.
    if ((route.how !== 'send' && route.how !== 'official') || !post.owns(row.session)) free();
    else void this.deliver(row.session, key, item, 'command', free);
  }

  /** What waits stops waiting for a turn, and waits for the user. */
  hold(session: string, reason: HoldReason, why?: Say): void {
    const before = this.read(session);
    const { items } = this.change(session, (state) => holdWaiting(state, why));
    if (items !== before.items) this.deps.report.chatQueueHeld({ reason, queue_length: items.length });
  }

  add(session: string, letter: Letter): void {
    const { backend, report } = this.deps;
    if (!canEnqueueMessage(this.read(session))) return refuse({ say: 'error.queueFull' });
    const { items } = this.change(session, (state) => addWaiting(state, letter));
    report.chatMessageQueued({ backend, queue_length: items.length, has_attachments: letter.images.length > 0 });
  }

  /** A message has left this phone, from the queue or directly. */
  posted(session: string, letter: Letter, posted: Posted): void {
    if ('refused' in posted) {
      this.giveBack(session, letter, posted.refused, 'send_failed');
      return;
    }
    this.change(session, (state) => removeQueuedMessage(state, letter.id));
    if (posted.to === 'unsure') this.hold(session, 'send_failed');
  }

  /** It provably never reached the Agent. Unless the user let go of it meanwhile, it is held, and the others with it. */
  private giveBack(session: string, letter: Letter, why: Say, reason: HoldReason): void {
    if (this.isClosed(letter.nonce)) {
      this.hold(session, reason);
      return;
    }
    const waited = this.read(session).items.some(({ id }) => id === letter.id);
    const { items } = this.change(session, (state) => holdWaiting(putBack(state, letter, why)));
    this.deps.report.chatQueueHeld({ reason, queue_length: items.length });
    if (waited) this.deps.failed(session, why);
  }

  /** It could not go to a conversation that was made for it, and nobody but the user can change that. */
  keep(session: string, letter: Letter, why: Say): void {
    this.giveBack(session, letter, why, 'preflight_failed');
  }

  /** `run_finished`, after the live run was ended. */
  finished(session: string, { stopReason, unappliedInput }: Finished, replaces: readonly string[]): void {
    const { agentName, now, post } = this.deps;
    // A Thread does all of this itself.
    if (!post.owns(session)) return;
    if (unappliedInput?.trim()) {
      const at = now();
      this.change(session, (state) => putBack(state, {
        id: createQueuedMessageId(at),
        nonce: createSendNonce(at),
        text: unappliedInput,
        images: [],
        createdAt: at,
        ...(replaces.length ? { replaces } : {}),
      }, { say: 'note.givenBack', with: { agent: agentName() } }));
    }
    if (stopReason === 'cancelled') this.hold(session, 'abort');
    else if (stopReason === 'error') this.hold(session, 'run_error');
    else this.pump(session);
  }

  /** A Thread that takes over resumes all of a queue or nothing, so what is held here holds all of it there. */
  ownerChanged(): void {
    for (const session of [...getSendFiles().of(this.deps.connectionId).queues.keys()]) this.change(session, (state) => state);
    this.look();
  }

  settled(session: string, nonce: string, to: Delivered): void {
    if (this.isClosed(nonce)) return;
    this.deps.sent(this.deps.rows.of(session)?.key ?? innerKey(this.deps.backend, session), nonce, to);
  }

  private read(session: string): MessageQueueState {
    return getMessageQueueStore().read(this.deps.post.scopeKey(session));
  }

  private change(session: string, next: (state: MessageQueueState) => MessageQueueState): MessageQueueState {
    const { post } = this.deps;
    const owned = post.owns(session);
    return getMessageQueueStore().update(post.scopeKey(session), (state) => (owned ? next(state) : pauseAll(next(state))));
  }

  /** The user let go of it. */
  private isClosed(nonce: string): boolean {
    return sendRecord(this.deps.connectionId, nonce)?.state === 'closed';
  }

  /** It will not become free by itself. */
  private isOver(route: Route): route is Extract<Route, { how: 'no' | 'handover' }> {
    return route.how === 'handover' || (route.how === 'no' && !PASSES.has(typeof route.why === 'string' ? '' : route.why.say));
  }

  private fail(session: string, why: Say): void {
    this.hold(session, 'preflight_failed', why);
    this.deps.failed(session, why);
  }

  private wayOf(session: string, route: Route, { images }: QueuedMessage, errand: Errand): Way | undefined {
    if (this.isOver(route)) return refuse(whyNoRoute(route));
    // It may have been in the line for long, and the turn it waited for may not be the last thing known any more.
    if (route.how === 'send') return errand === 'command' || this.mayFollow(session) ? 'send' : undefined;
    if (route.how !== 'official' || errand === 'delivery') return undefined;
    if (images.length) return refuse(typeof route.textOnly === 'object' ? route.textOnly : UNSUPPORTED);
    return 'official';
  }

  /** `begin`: a change of the queue that must not be taken for a turn of its own. */
  private async deliver(session: string, key: string, item: QueuedMessage, errand: 'command' | 'delivery', begin?: () => void): Promise<void> {
    this.inLine.set(session, (this.inLine.get(session) ?? 0) + 1);
    let again = false;
    try {
      begin?.();
      again = await this.tryIt(session, key, letterOf(item), errand);
    } finally {
      const left = this.inLine.get(session)! - 1;
      if (left) this.inLine.set(session, left);
      else this.inLine.delete(session);
    }
    // Something may have changed while it was in the line.
    if (again) contain(() => this.pump(session));
  }

  /** False when it has to wait for a change of the connection. */
  private async tryIt(session: string, key: string, letter: Letter, errand: Errand): Promise<boolean> {
    const { backend, now, post, report } = this.deps;
    let isOut = false;
    const start = () => {
      const { sendingId } = this.change(session, (state) => markSending(state, letter));
      isOut = sendingId === letter.id;
      return isOut;
    };
    try {
      const posted = await post.hand(key, letter, { errand, start, way: (route) => this.wayOf(session, route, letter, errand) });
      if (!posted || 'refused' in posted) return true;
      if (posted.to !== 'unsure') {
        const { items } = this.read(session);
        report.chatQueuedMessageDelivered({ backend, wait_ms: now() - letter.createdAt, remaining: items.length });
      }
      this.settled(session, letter.nonce, posted.to);
      return true;
    } catch (error) {
      const why = error instanceof Refused ? error.why : { say: 'error.other' };
      // The connection went away first. It waits on, and is looked at again when that is back.
      if (!isOut && why.say === 'error.offline') return false;
      if (this.read(session).items.some(({ id }) => id === letter.id)) this.giveBack(session, letter, why, 'preflight_failed');
      return true;
    }
  }
}
