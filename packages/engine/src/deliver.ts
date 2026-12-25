import { agentFace, Refused, splitInner, type Delivered, type Fate, type Text } from '@clawket/inbox';
import type { RunUpdate } from './backend';
import type { Accepted } from './accepted';
import { targetOf, type Found, type List } from './list';
import type { Aside } from './patience';
import { may, OWNER, type Receiver } from './permissions';
import { refusal, type Post, type Way } from './post';
import type { Routes } from './route';
import type { Entry, Queue } from './store/queue';
import { deliveredTo, handled, NotNow, type Id, type Receipts } from './store/receipts';
import type { State } from './store/state';

/**
 * Why a waiting message may go now. `turn`: the run it waited for was ours and has ended well. `free`: nothing
 * stands in its way any more. `release`: the user said so.
 */
type Cause = 'turn' | 'free' | 'release';
type Finished = Extract<RunUpdate, { type: 'run_finished' }>;

/** After a restart the Agent's records have this long to say what became of a message. */
const EVIDENCE_WITHIN = 60_000;
const ASK_AGAIN = 2_000;
const MOST_FATES = 50;
/** The sender of what an Agent gave back. */
const ENGINE = 'engine';

/** Reasons that pass by themselves. For any other the user has to do something. */
const PASSES = new Set(['error.offline', 'route.offline', 'route.readOnly']);

interface DeliverParts {
  list: List;
  routes: Routes;
  accepted: Accepted;
  receipts: Receipts;
  queue: Queue;
  state: State;
  post: Post;
  /** The sender as it is now. Undefined for a device that was removed. */
  device(id: string): Receiver | undefined;
  changed(key: string): void;
  sent(key: string, nonce: string, to: Delivered): void;
  aside: Aside;
}

/** Messages that wait: when they go out, and what becomes of them. */
export class Deliver {
  /** What a conversation was freed by while a message was on its way. */
  private readonly missed = new Map<string, Cause>();
  private readonly pumping = new Set<string>();
  /** Messages the owner let go although their sender may no longer send. */
  private readonly approved = new Set<string>();
  private isStopped = false;

  constructor(private readonly parts: DeliverParts) {}

  /** As whom a message goes: its sender, if that one still may, or the owner, who let it go. */
  private sender(entry: Entry, found: Found): Receiver | undefined {
    const isOwners = entry.device === ENGINE || this.approved.has(entry.nonce);
    const sender = isOwners ? OWNER : this.parts.device(entry.device);
    return sender && may(sender, 'send', targetOf(found)) ? sender : undefined;
  }

  /** A message whose sender has lost the right to send it is only shown to the owner. */
  shows(viewer: Receiver, entry: Entry, found: Found): boolean {
    return viewer.owner || this.sender(entry, found) !== undefined;
  }

  /** A message of the queue that this receiver may see. Any other has been handled. */
  entry(viewer: Receiver, key: string, nonce: string): Entry {
    const found = this.parts.list.open(viewer, key);
    const entry = this.parts.queue.of(key).find((other) => other.nonce === nonce);
    if (!entry || !this.shows(viewer, entry, found)) throw handled();
    return entry;
  }

  private pump(key: string, cause: Cause): void {
    this.parts.aside('deliver', this.sendNext(key, cause));
  }

  /** Sends the next message that waits, if it may go now. Rejects when it could not, for the log. */
  private async sendNext(key: string, cause: Cause): Promise<void> {
    const { list, queue, routes } = this.parts;
    if (routes.busy.has(key) || this.pumping.has(key)) {
      if (cause !== 'free' || !this.missed.has(key)) this.missed.set(key, cause);
      return;
    }
    const found = list.find(key);
    const entry = queue.next(key);
    if (!found || !entry || this.isStopped) return;
    const { backend } = found.lane;
    const route = routes.of(found);
    const isFree = route.how === 'send' || (cause === 'release' && route.how === 'official');
    const isOver = route.how === 'handover' || (route.how === 'no' && !PASSES.has(sayOf(route.why)));
    if (!isFree && !isOver) return;
    if (cause === 'free' && !backend.sendsWhenFree) return this.hold(key, isOver ? refusal(route).why : undefined);
    // The list that says it is over can be old. `Post` asks anew, and only that refuses the message.
    this.pumping.add(key);
    try {
      await this.deliver(found, entry, cause);
    } catch (error) {
      if (error instanceof NotNow) return;
      if (error instanceof Refused) this.fail(key, error.why);
      throw error;
    } finally {
      this.pumping.delete(key);
      this.parts.changed(key);
      this.free(key);
    }
  }

  /** Nothing is on its way there any more, so whatever has happened meanwhile counts now. */
  free(key: string): void {
    const cause = this.missed.get(key);
    if (this.parts.routes.busy.has(key) || this.pumping.has(key)) return;
    this.missed.delete(key);
    if (cause) this.pump(key, cause);
  }

  /** Looks after everything that waits, such as after a new list. */
  look(): void {
    for (const key of this.parts.queue.waiting()) this.pump(key, 'free');
  }

  private async deliver(found: Found, entry: Entry, cause: Cause): Promise<void> {
    const { post, queue } = this.parts;
    const { key } = found;
    const sender = this.sender(entry, found);
    if (!sender) {
      this.hold(key, { say: this.parts.device(entry.device) ? 'error.viewOnly' : 'error.notPaired' });
      return;
    }
    const way: Way = (route) => {
      if (route.how === 'send') return 'send';
      if (route.how === 'official' && cause === 'release') return 'official';
      if (route.how === 'no' && PASSES.has(sayOf(route.why))) return 'wait';
      if (route.how === 'no' || route.how === 'handover') throw refusal(route);
      return 'wait';
    };
    const to = await queue.deliver(key, entry, async (now, mark) => {
      const done = await post.hand(key, sender, now, { way, mark });
      if (!done) throw new NotNow();
      return done;
    });
    this.approved.delete(entry.nonce);
    this.parts.sent(key, entry.nonce, to);
  }

  private hold(key: string, why?: Text): void {
    this.parts.queue.hold(key, why);
    this.parts.changed(key);
  }

  /** The user is not looking there, so the list says it. */
  private fail(key: string, why: Refused['why']): void {
    const { state } = this.parts;
    const line = { say: 'stop.queueFailed', with: { why } };
    state.set({ failed: { ...state.now.failed, [key]: { at: Date.now(), line } } });
  }

  /**
   * The user lets one message go. Refused before anything changes where the hub knows by itself that it could not go.
   * Who holds the conversation may be another one by now, so `Post` asks, and a message it refuses is held again.
   */
  release(viewer: Receiver, key: string, nonce: string): void {
    const { list, queue, routes } = this.parts;
    this.entry(viewer, key, nonce);
    const route = routes.of(list.open(viewer, key), {});
    if (route.how === 'no') throw refusal(route);
    queue.release(key, nonce);
    if (viewer.owner) this.approved.add(nonce);
    this.parts.changed(key);
    this.pump(key, 'release');
  }

  /** A run is over. `isOurs`: Clawket started it. */
  finished(key: string, { runId, stopReason, unappliedInput }: Finished, isOurs: boolean): void {
    const { accepted, queue } = this.parts;
    if (unappliedInput?.trim()) {
      const why = { say: 'note.givenBack', with: { agent: agentFace(agentOf(key)).name } };
      queue.giveBack(key, unappliedInput, accepted.giveBack(key, runId), why);
    }
    accepted.endRun(key, runId);
    if (stopReason !== 'end_turn') this.hold(key);
    else this.pump(key, isOurs ? 'turn' : 'free');
    this.parts.changed(key);
  }

  /** What became of the messages that a page lost sight of. */
  async fate(viewer: Receiver, nonces: string[]): Promise<Record<string, Fate>> {
    const { receipts } = this.parts;
    const asked = nonces.slice(0, MOST_FATES).map(async (nonce): Promise<[string, Fate]> => {
      const id: Id = { device: viewer.id, nonce };
      const fate = receipts.fate(id);
      if (fate.state !== 'started' || receipts.isRunning(id)) return [nonce, fate];
      // A restart cut it off. Not settled here: the records may say more later.
      const proven = await this.prove(id.nonce, fate.key).catch(() => undefined);
      return [nonce, { ...fate, state: 'done', to: 'unsure', ...proven }];
    });
    return Object.fromEntries(await Promise.all(asked));
  }

  /** The Agent's own records, all of them where the conversation is not known. Rejects when they cannot tell. */
  private async prove(nonce: string, key?: string): Promise<{ key: string; to: 'sent' | 'steered' | 'official' } | undefined> {
    const { list, post } = this.parts;
    if (key !== undefined) return post.evidence({ key, agent: agentOf(key) }, nonce);
    const answers = await Promise.allSettled([...list.lanes.keys()].map((agent) => post.evidence({ agent }, nonce)));
    const found = answers.flatMap((answer) => (answer.status === 'fulfilled' && answer.value ? [answer.value] : []))[0];
    if (!found && answers.some(({ status }) => status === 'rejected')) throw new Refused({ say: 'error.uncertain' });
    return found;
  }

  /**
   * After a start: settles what the last engine was about when it ended. A message from the queue moves to
   * `unsure` when the records say nothing in time. One that was sent directly stays open for its page.
   */
  async recover(): Promise<void> {
    const { queue, receipts } = this.parts;
    for (const id of receipts.recent()) this.recall(id);
    const until = Date.now() + EVIDENCE_WITHIN;
    let entries = queue.open();
    let direct = receipts.open().filter(({ id }) => !entries.some(({ entry }) => entry.nonce === id.nonce));
    while (entries.length + direct.length > 0 && !this.isStopped) {
      const isLast = Date.now() >= until;
      const left = await Promise.all(entries.map(async ({ entry, key }) => {
        const proven = await this.prove(entry.nonce, key).then((found) => found?.to ?? 'unsure', () => (isLast ? 'unsure' : undefined));
        if (!proven || this.isStopped) return [{ entry, key }];
        queue.settle(key, entry, proven);
        this.recall(entry);
        this.parts.sent(key, entry.nonce, proven);
        this.parts.changed(key);
        return [];
      }));
      entries = left.flat();
      const open = await Promise.all(direct.map(async ({ id, key }) => {
        const proven = await this.prove(id.nonce, key).then((found) => ({ found }), () => undefined);
        if (proven?.found && !this.isStopped) {
          receipts.settle(id, proven.found);
          this.recall(id);
        }
        return proven ? [] : [{ id, key }];
      }));
      direct = isLast ? [] : open.flat();
      if (entries.length + direct.length > 0) await new Promise((resolve) => setTimeout(resolve, ASK_AGAIN));
    }
  }

  /** Which row a message is was known only to the engine that sent it. */
  private recall(id: Id): void {
    const receipt = this.parts.receipts.get(id);
    const to = deliveredTo(receipt);
    if (receipt?.key && receipt.since && (to === 'sent' || to === 'steered' || to === 'official')) {
      this.parts.accepted.recall(receipt.key, id.nonce, to, receipt.since);
    }
  }

  stop(): void {
    this.isStopped = true;
  }
}

const agentOf = (key: string): string => splitInner(key)?.agent ?? '';
const sayOf = (why: Text): string => (typeof why === 'string' ? '' : why.say);
