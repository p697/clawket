import type { AgentAdapter } from '@clawket/agent-protocol';
import { Refused, type Say } from '@clawket/inbox';

import type { ConnectionCoordinator, ConnectionStanding } from '../connection';
import { MAX_WATCHED_CONNECTIONS } from '../connection/watchers';

/** Together below the 60 s after which the page calls the outcome of a command unknown. */
export const LINE_LIMIT_MS = 15_000;
export const READY_LIMIT_MS = 10_000;
export const SETTLE_LIMIT_MS = 30_000;

/**
 * `urgent`: stop and answer, before everything else. `command`: whatever else the
 * user asked for. `delivery`: a waiting message that goes out by itself.
 */
export type Errand = 'urgent' | 'command' | 'delivery';

/** The connection in use, lent to one operation. */
export type Loan = {
  /**
   * The very adapter native screens use, because helpers keep state by its identity.
   * Read it anew for every request and never keep it across an `await`: once the
   * connection is not in use any more, or the loan is over, reading it throws, and
   * so nothing is sent. A watcher never writes.
   */
  readonly adapter: AgentAdapter;
  readonly generation: number;
  /**
   * Ends the loan: the last request is out, and others need not wait for the answer.
   * A method that sends several requests, such as reading history with its retries,
   * is out when it settles. Without this call the loan ends when the operation does.
   */
  written(): void;
};

export type Operation<T> = (loan: Loan) => Promise<T>;

export type BrokerCoordinator = Pick<
  ConnectionCoordinator,
  | 'canStepAside'
  | 'canSwapTo'
  | 'generationOf'
  | 'getAdapter'
  | 'getSnapshot'
  | 'onUnpublishedChange'
  | 'setKeptOpen'
  | 'standingOf'
  | 'subscribe'
  | 'takeIntoUse'
>;

type Ready = { adapter: AgentAdapter; generation: number };

type Turn = {
  connectionId: string;
  errand: Errand;
  check?: () => Say | undefined;
  /** Settles the caller's promise and resolves when the next turn may come. Never rejects. */
  start: (ready: Ready) => Promise<void>;
  refuse: (why: Say) => void;
  lineTimer?: ReturnType<typeof setTimeout>;
};

/**
 * Where activation belongs. `mayConnect`: the user opened it and it has not been
 * ready since. `asked`: that opening has reached the coordinator.
 */
type Place = { connectionId: string; mayConnect: boolean; asked?: true };

const OFFLINE: Say = { say: 'error.offline' };

/**
 * All 3.x sources share one: it alone decides which connection is in use while the
 * 4.0 client runs. Whatever is open already it only swaps in. A command of the user
 * may connect what is closed; deliveries and the way back connect nothing.
 */
export class SourceBroker {
  private readonly line: Turn[] = [];
  private readonly pins: Place[] = [];
  private readonly unsettled = new Map<string, number>();
  /** Turns that wait for a change of their connection. */
  private readonly waiting = new Set<() => void>();
  private readonly unsubscribe: Array<() => void>;
  private viewed: Place | null = null;
  /** Where a delivery found activation: on screen, chosen by native code, or just the last one used. */
  private borrowed: string | null = null;
  /** The connection in use as the broker left it; null until the registry has loaded. */
  private placed: string | null;
  /** Activation is not where it belongs, and the broker is to bring it back. */
  private returning = false;
  /** The way back failed. Tried again after the next change. */
  private stuck = false;
  private busy = false;
  private disposed = false;

  constructor(private readonly coordinator: BrokerCoordinator) {
    this.placed = coordinator.getSnapshot().activeConnectionId;
    this.unsubscribe = [coordinator.subscribe(this.advance), coordinator.onUnpublishedChange(this.advance)];
  }

  /**
   * Which connection the conversation on screen belongs to. `user`: the user has just
   * opened it, so it may connect. `page`: repeated or restored, so it may not.
   */
  view(connectionId: string | null, by: 'user' | 'page'): void {
    if (this.viewed?.connectionId !== connectionId || by === 'user') {
      this.viewed = connectionId === null ? null : { connectionId, mayConnect: by === 'user' };
      this.relocate();
    }
    this.advance();
  }

  /**
   * A native page the user opened keeps its connection in use until it calls the
   * returned function. A command for another connection still runs, then comes back.
   */
  pin(connectionId: string): () => void {
    const pin: Place = { connectionId, mayConnect: true };
    this.pins.push(pin);
    this.relocate();
    this.advance();
    return () => {
      const index = this.pins.indexOf(pin);
      if (index < 0) return;
      this.pins.splice(index, 1);
      this.relocate();
      this.advance();
    };
  }

  /**
   * Runs `operation` with the connection in use, one at a time. Rejects with `Refused`
   * only before it starts, so nothing was sent; afterwards the outcome is the operation's own.
   * `check` looks at route and access again right before the start.
   */
  withActive<T>(
    connectionId: string,
    operation: Operation<T>,
    { errand, check }: { errand: Errand; check?: () => Say | undefined },
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const refuse = (why: Say) => reject(new Refused(why));
      const why = this.disposed ? OFFLINE : refusal(this.coordinator.standingOf(connectionId));
      if (why) {
        refuse(why);
        return;
      }
      const start = (ready: Ready) => this.operate(connectionId, ready, (loan) => {
        // Started at once, and an operation that throws instead of rejecting counts the same.
        const result = (async () => operation(loan))();
        resolve(result);
        return result;
      });
      const turn: Turn = { connectionId, errand, check, refuse, start };
      // A delivery waits until its connection can be used without connecting it. A person does not.
      if (errand !== 'delivery') {
        turn.lineTimer = setTimeout(() => {
          this.line.splice(this.line.indexOf(turn), 1);
          refuse(OFFLINE);
        }, LINE_LIMIT_MS);
      }
      this.line.push(turn);
      this.keepOpen();
      this.advance();
    });
  }

  dispose(): void {
    this.disposed = true;
    for (const unsubscribe of this.unsubscribe) unsubscribe();
    for (const wake of [...this.waiting]) wake();
    for (const turn of this.line.splice(0)) {
      clearTimeout(turn.lineTimer);
      turn.refuse(OFFLINE);
    }
    this.coordinator.setKeptOpen(new Set());
  }

  private readonly advance = (): void => {
    this.stuck = false;
    for (const wake of [...this.waiting]) wake();
    this.next();
  };

  private next(): void {
    if (this.busy || this.disposed) return;
    const step = this.nextStep();
    if (!step) return;
    this.busy = true;
    void step().finally(() => {
      this.busy = false;
      this.next();
    });
  }

  private nextStep(): (() => Promise<void>) | null {
    const { activeConnectionId } = this.coordinator.getSnapshot();
    if (this.placed !== null && activeConnectionId !== this.placed) {
      // Native code took another connection into use, such as one being paired. Leave it there.
      this.returning = false;
      this.borrowed = null;
    }
    this.placed = activeConnectionId;
    const command = this.take((turn) => turn.errand === 'urgent') ?? this.take((turn) => turn.errand === 'command');
    if (command) return () => this.run(command);

    const home = this.home();
    const inUse = home && this.coordinator.getAdapter(home.connectionId);
    if (home && inUse) {
      this.returning = false;
      this.borrowed = null;
      if (inUse.state === 'ready') home.mayConnect = false;
    }
    const goHome = home && this.returning && !this.stuck;
    // The user waits for this one, so it goes before deliveries.
    if (goHome && home.mayConnect && !(home.asked && activeConnectionId === home.connectionId)
      && this.coordinator.standingOf(home.connectionId) === 'open') return () => this.goTo(home, 'open');

    const delivery = this.take((turn) => turn.errand === 'delivery' && this.mayDeliver(turn.connectionId, home));
    if (delivery) return () => this.run(delivery);

    if (goHome && this.coordinator.canSwapTo(home.connectionId)) return () => this.goTo(home, 'swap');
    this.keepOpen();
    return null;
  }

  private take(fits: (turn: Turn) => boolean): Turn | undefined {
    const index = this.line.findIndex(fits);
    if (index < 0) return undefined;
    const [turn] = this.line.splice(index, 1);
    clearTimeout(turn!.lineTimer);
    return turn;
  }

  private home(): Place | null {
    return this.pins.at(-1)
      ?? (this.borrowed === null ? this.viewed : { connectionId: this.borrowed, mayConnect: false });
  }

  /** The user has gone somewhere else: activation follows from wherever it is. */
  private relocate(): void {
    this.placed = this.coordinator.getSnapshot().activeConnectionId;
    this.returning = true;
    this.borrowed = null;
  }

  /** False while it has to wait. One that only the user can help takes its turn, to be refused. */
  private mayDeliver(connectionId: string, home: Place | null): boolean {
    const standing = this.coordinator.standingOf(connectionId);
    if (standing !== 'open') return standing !== 'starting';
    const pin = this.pins.at(-1);
    if (pin && pin.connectionId !== connectionId) return false;
    const inUse = this.coordinator.getAdapter(connectionId);
    if (inUse) return inUse.state === 'ready';
    if (!this.coordinator.canSwapTo(connectionId)) return false;
    // Whatever is in use must survive as a watcher, unless it is given up already and nobody looks at it.
    const { activeConnectionId, recoveryFailed } = this.coordinator.getSnapshot();
    return this.coordinator.canStepAside()
      || (recoveryFailed === true && home?.connectionId !== activeConnectionId);
  }

  private async goTo(home: Place, how: 'open' | 'swap'): Promise<void> {
    if (how === 'open') home.asked = true;
    const moved = await this.move(home.connectionId, how).catch(() => false);
    if (!moved) this.stuck = true;
  }

  private async move(connectionId: string, how: 'open' | 'swap'): Promise<boolean> {
    this.keepOpen();
    const moved = await this.coordinator.takeIntoUse(connectionId, how);
    const now = moved ? connectionId : this.coordinator.getSnapshot().activeConnectionId;
    if (now !== this.placed) this.returning = true;
    this.placed = now;
    return moved;
  }

  private async run(turn: Turn): Promise<void> {
    let ready: Ready;
    try {
      ready = await this.makeReady(turn);
      // Nothing may come between these checks and the start.
      const { connectionId } = turn;
      const why = refusal(this.coordinator.standingOf(connectionId))
        ?? (this.disposed || ready.adapter.state !== 'ready'
          || this.coordinator.getAdapter(connectionId) !== ready.adapter
          || this.coordinator.generationOf(connectionId) !== ready.generation ? OFFLINE : turn.check?.());
      if (why) throw new Refused(why);
    } catch (error) {
      turn.refuse(error instanceof Refused ? error.why : OFFLINE);
      return;
    }
    await turn.start(ready);
  }

  private async makeReady({ connectionId, errand }: Turn): Promise<Ready> {
    const { coordinator } = this;
    const late = Date.now() + READY_LIMIT_MS;
    while (coordinator.standingOf(connectionId) === 'starting') await this.change(late);
    if (!coordinator.getAdapter(connectionId)) {
      const home = this.home();
      const opening = home?.connectionId === connectionId && home.mayConnect;
      // Noted before the swap: the user may open something else while it is saved.
      if (errand === 'delivery' && !this.returning) this.borrowed = coordinator.getSnapshot().activeConnectionId;
      // Opening lists and checks as well, which a stop or an answer on an open socket does not need.
      let moved = (errand === 'delivery' || (!opening && coordinator.canSwapTo(connectionId)))
        && await this.move(connectionId, 'swap');
      if (!moved && errand !== 'delivery') moved = await this.move(connectionId, 'open');
      if (!moved) throw new Refused(refusal(coordinator.standingOf(connectionId)) ?? OFFLINE);
      if (errand !== 'delivery') this.borrowed = null;
    }
    let seen: Ready | null = null;
    for (;;) {
      const why = refusal(coordinator.standingOf(connectionId));
      if (why) throw new Refused(why);
      const adapter = coordinator.getAdapter(connectionId);
      const generation = coordinator.generationOf(connectionId);
      // Another adapter may lead to another computer, and a new socket has missed events.
      if (seen && (seen.adapter !== adapter || seen.generation !== generation)) throw new Refused(OFFLINE);
      if (!adapter && coordinator.getSnapshot().activeConnectionId !== connectionId) throw new Refused(OFFLINE);
      if (adapter && generation !== null) {
        seen = { adapter, generation };
        if (adapter.state === 'ready') return seen;
      }
      await this.change(late);
    }
  }

  /** The next change of any connection or of the account. Rejects when the time is up. */
  private change(late: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const give = () => {
        this.waiting.delete(wake);
        reject(new Refused(OFFLINE));
      };
      const timer = setTimeout(give, Math.max(0, late - Date.now()));
      const wake = () => {
        clearTimeout(timer);
        if (this.disposed) return give();
        this.waiting.delete(wake);
        resolve();
      };
      this.waiting.add(wake);
    });
  }

  /**
   * Resolves when activation may leave: once everything is written if the adapter can
   * live on as a watcher until the answer comes, else with the answer or after 30 s.
   */
  private operate(
    connectionId: string,
    { adapter, generation }: Ready,
    operation: (loan: Loan) => Promise<unknown>,
  ): Promise<void> {
    return new Promise((resolve) => {
      let over = false;
      const leave = () => {
        over = true;
        resolve();
      };
      const timer = setTimeout(leave, SETTLE_LIMIT_MS);
      const settled = () => {
        const left = this.unsettled.get(connectionId)! - 1;
        if (left > 0) this.unsettled.set(connectionId, left);
        else this.unsettled.delete(connectionId);
        clearTimeout(timer);
        this.keepOpen();
        leave();
      };
      this.unsettled.set(connectionId, (this.unsettled.get(connectionId) ?? 0) + 1);
      const written = () => {
        over = true;
        if (this.coordinator.getAdapter(connectionId) === adapter && this.coordinator.canStepAside()
          // One place among the watchers is left for the connection activation returns to.
          && this.unsettled.size < MAX_WATCHED_CONNECTIONS) resolve();
      };
      const lent = () => {
        // A plain error, not `Refused`: what the operation sent before stays sent.
        if (over || this.coordinator.getAdapter(connectionId) !== adapter) {
          throw new Error('This connection is no longer in use here');
        }
        return adapter;
      };
      operation({ get adapter() { return lent(); }, generation, written }).then(settled, settled);
    });
  }

  /**
   * Watchers that must not give way to others at the cap: those with an open request,
   * those to return to, and as far as there is room those a delivery waits for, because
   * a delivery connects nothing.
   */
  private keepOpen(): void {
    if (this.disposed) return;
    const kept = new Set(this.unsettled.keys());
    for (const place of [this.home(), this.viewed]) if (place) kept.add(place.connectionId);
    for (const { connectionId, errand } of this.line) {
      if (kept.size >= MAX_WATCHED_CONNECTIONS) break;
      if (errand === 'delivery') kept.add(connectionId);
    }
    this.coordinator.setKeptOpen(kept);
  }
}

function refusal(standing: ConnectionStanding): Say | undefined {
  if (standing === 'open' || standing === 'starting') return undefined;
  return standing === 'locked' ? { say: 'error.locked' } : OFFLINE;
}
