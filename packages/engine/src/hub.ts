import {
  COMMANDS, innerKey, isCommand, Refused, splitInner, unknownOutcome,
  type AgentId, type Bytes, type Command, type Delivered, type Host, type Params, type Result, type SourceEvent,
} from '@clawket/inbox';
import { Accepted } from './accepted';
import { answerAsk, Asks } from './asks';
import { Audience, type AudienceParts } from './audience';
import type { Backend } from './backend';
import { Client } from './clients';
import { Convs } from './conv';
import { Deliver } from './deliver';
import { Ear } from './ear';
import { find } from './find';
import type { Attached, Hub as Inbox, Part } from './gate';
import { Library } from './library';
import { List, targetOf, type Places } from './list';
import { Pages } from './pages';
import { inTime, NoAnswer, type Aside } from './patience';
import { covers, type Receiver, type Target } from './permissions';
import { Post } from './post';
import { Rounds } from './rounds';
import { Routes } from './route';
import { Runs } from './runs';
import { Send } from './send';
import { Settings } from './settings';
import type { Shelf } from './shelf';
import type { Queue } from './store/queue';
import type { Receipts } from './store/receipts';
import type { State } from './store/state';
import { gatewayOrigin } from './target';

export interface HubOptions {
  state: State;
  receipts: Receipts;
  queue: Queue;
  /** In the order in which they are shown. */
  backends: readonly Backend[];
  shelf: Shelf;
  places: Places;
  /** A sender as it is now, the owner included. Undefined for a device that was removed. */
  device(id: string): Receiver | undefined;
  host: AudienceParts['host'];
  /** A device waits for notifications. */
  isKeen(): boolean;
  /** Makes room for a newer engine. Undefined: refused. */
  retire?(version: string, when: 'idle' | 'now'): { turns: number } | undefined;
  /** Never gets what anybody wrote. */
  log(event: { agent?: AgentId; command?: string; error: string }): void;
}

/** Before the first list nobody knows whether a conversation exists. */
const FIRST_LIST = 6_000;
const LOOK_AGAIN = 50;

function nameOf(error: unknown): string {
  if (error instanceof Refused) return error.cause === undefined ? error.why.say : `${error.why.say} (${nameOf(error.cause)})`;
  if (!(error instanceof Error)) return 'unknown';
  // Such as `EIO`, where the name is only `Error`.
  return 'code' in error && typeof error.code === 'string' ? error.code : error.name;
}

type Handler<C extends Command> = (viewer: Receiver, params: Params<C>) => Result<C> | Promise<Result<C>>;
type Handlers = { [C in Command]?: Handler<C> };

/**
 * Every Agent of this computer as one inbox. It knows what a `Backend` can do and never which product it is. What a
 * device may do and see is decided by the `Gate` in front of it. Scope counts here only where an answer is built for it.
 */
export class Hub implements Inbox {
  private readonly clients = new Set<Client>();
  private readonly accepted = new Accepted();
  private readonly runs: Runs;
  private readonly asks: Asks;
  private readonly routes: Routes;
  private readonly list: List;
  private readonly post: Post;
  private readonly sending: Send;
  private readonly deliver: Deliver;
  private readonly convs: Convs;
  private readonly pages: Pages;
  private readonly audience: Audience;
  private readonly rounds: Rounds;
  private readonly ear: Ear;
  private readonly settings: Settings;
  private readonly handlers: Handlers;
  private readonly aside: Aside = (command, work) => {
    work.catch((error) => this.options.log({ command, error: nameOf(error) }));
  };
  /** Commands that are not answered yet. */
  private readonly open = new Set<Promise<unknown>>();
  private creating = 0;
  private clock = 0;
  private isStopped = false;

  constructor(private readonly options: HubOptions) {
    const { backends, device, host, isKeen, log, places, queue, receipts, shelf, state } = options;
    const { accepted, aside, clients } = this;
    const tick = () => this.tick();
    const changed = (key: string) => this.changed(key);
    const sent = (key: string, nonce: string, to: Delivered) => this.audience.tell(key, { t: 'sent', key, nonce, to });

    const runs = this.runs = new Runs((key, live) => {
      list.publish(key);
      this.convs.live(key, live);
    });
    const asks = this.asks = new Asks((key) => {
      list.publish(key);
      this.convs.way(key, true);
    });
    const routes = this.routes = new Routes(runs, asks);
    const list = this.list = new List(
      backends, state, places,
      { live: (key) => runs.get(key), asks: (key) => asks.of(key), queued: (key) => queue.of(key).length },
      (changes) => {
        this.audience.rows(changes);
        // What stood in the way of a waiting message may be gone.
        this.deliver.look();
      },
      (agent, error) => log({ agent, command: 'list', error: nameOf(error) }),
      aside,
    );
    const audience = this.audience = new Audience({ list, state, backends, clients, host, tick });
    const post = this.post = new Post({ list, runs, routes, accepted, queue, state, shelf, device, changed, free: (key) => this.deliver.free(key) });
    this.sending = new Send({ list, runs, routes, receipts, queue, post, changed });
    const deliver = this.deliver = new Deliver({ list, routes, accepted, receipts, queue, state, post, device, changed, sent, aside });
    const pages = this.pages = new Pages(() => this.convs.isBusy);
    const convs = this.convs = new Convs({ list, runs, asks, routes, accepted, queue, deliver, pages, shelf, clients, tick, sent, aside });
    const rounds = this.rounds = new Rounds({ backends, clients, state, list, runs, asks, convs, deliver, pages, isKeen, turns: () => this.turns(), aside });
    this.ear = new Ear({ list, runs, asks, convs, deliver, audience, rounds, queue, state, aside });
    this.settings = new Settings({
      list, runs, routes, state, audience, device, refresh: (agent) => rounds.refreshSoon(agent),
      keepQuota: (agent, quota) => this.ear.keepQuota(agent, quota),
      failed: (agent, error) => log({ agent, command: 'quota', error: nameOf(error) }),
    });
    this.handlers = this.commands();
  }

  async start(): Promise<void> {
    const { backends, log, state } = this.options;
    // What was there before Clawket is nobody's turn.
    if (state.now.since === 0) state.set({ since: Date.now() });
    this.rounds.start();
    this.aside('recover', this.deliver.recover());
    // One that does not start holds nobody back. Its seat says what is wrong.
    await Promise.all(backends.map(async (backend) => {
      try {
        await inTime(FIRST_LIST, backend.start((event) => {
          if (!this.isStopped) this.ear.hear(backend, event);
        }));
      } catch (error) {
        log({ agent: backend.agent, command: 'start', error: nameOf(error) });
      }
      if (!this.isStopped) await this.rounds.refresh([backend.agent]);
    }));
    this.audience.isReady = true;
    this.hostChanged();
  }

  private tick(): number {
    this.clock = Math.max(this.clock + 1, Date.now());
    return this.clock;
  }

  private changed(key: string): void {
    this.list.publish(key);
    this.convs.changed(key);
  }

  /** Something that `HubOptions.host` tells is another now. */
  hostChanged(): void {
    this.audience.hostChanged();
  }

  attach(viewer: Receiver, send: (event: SourceEvent) => void): Attached {
    const client = new Client(viewer, send);
    this.clients.add(client);
    this.rounds.wake();
    try {
      this.audience.hello(client);
    } catch (error) {
      this.clients.delete(client);
      throw error;
    }
    return {
      view: (key) => {
        if (!this.clients.has(client)) return;
        this.rounds.wake();
        this.convs.view(client, key);
      },
      front: (on) => {
        client.isFront = on;
        if (on && this.clients.has(client)) this.rounds.wake();
      },
      close: () => {
        this.clients.delete(client);
      },
    };
  }

  host(): Host {
    return this.audience.host();
  }

  alerts(by: Receiver) {
    if (!this.audience.isReady) return;
    return {
      ...this.list.window(by),
      elsewhere: (key: string) => this.list.verdicts.elsewhere(key),
      run: (key: string) => this.runs.last(key),
      fresh: (key: string) => {
        const item = this.list.item(key);
        return !!item && (!!item.ask || this.list.verdicts.fresh(key, this.list.find(key)?.row.at ?? item.at));
      },
    };
  }

  detail(key: string) {
    const found = this.list.find(key);
    if (found) return { ask: this.asks.of(key)[0], canReply: this.routes.of(found).how === 'send' };
  }

  get isClosing(): boolean {
    return this.routes.isClosing;
  }

  endpoint(agent: string): string | undefined {
    return gatewayOrigin(agent, this.list.lanes.get(agent)?.backend.endpoint);
  }

  /** Match only a complete Bridge index against unique, visible native rows in its original project. */
  match(agent: string, project: string | undefined, moves: { key: string; nativeId: string }[]): string[] | undefined {
    const lane = this.list.lanes.get(agent);
    if (!lane?.isRead || lane.backend.seat.state !== 'ready') return;
    const ids = new Map<string, string | undefined>();
    for (const { session, nativeId } of lane.rows.values()) {
      if (nativeId) ids.set(nativeId, ids.has(nativeId) ? undefined : session);
    }
    const keys: string[] = [];
    for (const { key, nativeId } of moves) {
      const session = ids.get(nativeId);
      // A same-key fallback on the phone must never point at a different row.
      if (!session || (session !== key && lane.rows.has(key))) return;
      const found = this.list.find(innerKey(agent, session));
      if (!found || found.row.holding?.folderGone
        || (project && !covers([{ agent, roots: [project] }], targetOf(found)))) return;
      keys.push(found.key);
    }
    return keys;
  }

  conversation(key: string): Target | undefined {
    const found = this.list.find(key);
    return found && targetOf(found);
  }

  /** What `place` and `project` of a command name: a project, or an assistant, which belongs to the whole Agent. */
  project(agent: AgentId, id: string): Target | undefined {
    const seat = this.list.lanes.get(agent)?.backend.seat;
    if (seat?.members?.some((member) => member.id === id)) return { agent };
    const root = this.list.root(agent, id);
    return root === undefined ? undefined : { agent, folder: root };
  }

  /** A file belongs to the conversation that names it. */
  file(ref: string): Target | undefined {
    const key = this.options.shelf.owner(ref);
    return key === undefined ? undefined : this.conversation(key);
  }

  bytes(ref: string, part: Part): Promise<Bytes> {
    return this.options.shelf.read(ref, part);
  }

  /** Rejects with `Refused`. */
  async ask<C extends Command>(viewer: Receiver, name: C, params: Params<C>): Promise<Result<C>> {
    const handler: Handler<C> | undefined = isCommand(name) ? this.handlers[name] : undefined;
    if (!handler) throw new Refused({ say: 'error.unsupported' });
    this.rounds.wake();
    const answer = (async () => {
      const { agent, key, place, project = place } = params as Record<string, unknown>;
      // Whoever asks about a message next finds that it has begun.
      if (typeof key === 'string' && !this.list.find(key)) await this.known(key);
      if (typeof agent === 'string' && typeof project === 'string' && !this.project(agent, project)) await this.knownProject(viewer, agent, project);
      return handler(viewer, params);
    })();
    this.open.add(answer);
    try {
      return await answer;
    } catch (error) {
      if (error instanceof Refused && error.cause === undefined) throw error;
      this.options.log({ command: name, error: nameOf(error) });
      if (error instanceof Refused) throw error;
      if (COMMANDS[name].who === 'read') throw new Refused({ say: error instanceof NoAnswer ? 'error.noAnswer' : 'error.other' });
      return unknownOutcome(name);
    } finally {
      this.open.delete(answer);
    }
  }

  /** Waits for the first list of its Agent, which is not there right after a start. What it answers says why there is none. */
  async known(key: string): Promise<Refused | undefined> {
    const lane = this.list.lanes.get(splitInner(key)?.agent ?? '');
    await this.until(() => !lane || lane.isListed || !!this.list.find(key));
    return this.list.unread(key)?.why;
  }

  /** The same for a project, for which every list counts. One outside the scope of `by` is waited for like one that is nowhere. */
  async knownProject(by: Receiver, agent: AgentId, id: string): Promise<Refused | undefined> {
    const isThere = (): boolean => {
      const found = this.project(agent, id);
      return !!found && covers(by.scope, found);
    };
    await this.until(() => isThere() || (this.audience.isReady && this.list.isListed));
    return isThere() ? undefined : this.list.unreadProjects(agent);
  }

  private async until(isDone: () => boolean): Promise<void> {
    const end = Date.now() + FIRST_LIST;
    while (!isDone() && Date.now() < end && !this.isStopped) await new Promise((resolve) => setTimeout(resolve, LOOK_AGAIN));
  }

  private commands(): Handlers {
    const { asks, audience, convs, deliver, list, sending, settings } = this;
    const { device, queue, receipts, shelf, state } = this.options;
    const library = new Library({
      state, list, queue, device, pages: this.pages, routes: this.routes, accepted: this.accepted,
      sending: key => this.post.keys().includes(key), changed: key => this.changed(key),
    });
    return {
      conv: (viewer, params) => convs.open(viewer, params),
      find: (viewer, params) => find(list, this.pages, viewer, params),
      archive: (viewer, params) => library.archive(viewer, params),
      remove: (viewer, params) => library.remove(viewer, params),
      reset: (viewer, params) => library.reset(viewer, params),
      list: (viewer, { of, ...from }) => {
        const { cursor, items } = list.page(viewer, of, from);
        return { items, asOf: this.tick(), ...(cursor ? { cursor } : {}) };
      },
      projects: (viewer, { agent }) => settings.projects(viewer, agent),
      models: (viewer, params) => settings.models(viewer, params),
      skills: (viewer, params) => settings.skills(viewer, params),
      model: (viewer, params) => settings.model(viewer, params),
      permissions: (viewer, params) => settings.permissions(viewer, params),
      rename: (viewer, params) => settings.rename(viewer, params),
      official: (viewer, params) => settings.official(viewer, params),
      mark: (viewer, params) => settings.mark(viewer, params),
      check: (_, params) => settings.check(params),
      quota: (viewer) => settings.quota(viewer),
      fate: (viewer, { nonces }) => deliver.fate(viewer, nonces),
      send: (viewer, params) => sending.send(viewer, params),
      create: async (viewer, params) => {
        this.creating += 1;
        try {
          return await sending.create(viewer, params);
        } finally {
          this.creating -= 1;
        }
      },
      stop: async (viewer, { key }) => {
        await sending.stop(viewer, key);
        return {};
      },
      release: (viewer, { key, nonce }) => {
        deliver.release(viewer, key, nonce);
        return {};
      },
      unqueue: (viewer, { key, nonce }) => {
        deliver.entry(viewer, key, nonce);
        const { device, files, text } = queue.unqueue(key, nonce);
        this.changed(key);
        return { text, ...(files?.length ? { files: files.map((file) => shelf.shown(key, device, file)) } : {}) };
      },
      forget: (viewer, { key, nonce }) => {
        queue.forget({ device: viewer.id, nonce }, key);
        if (key !== undefined) this.changed(key);
        return {};
      },
      upload: (viewer, params) => shelf.take(viewer.id, params),
      show: (_, params) => shelf.show(params),
      retire: (_, { version, when }) => {
        const left = this.options.retire?.(String(version), when === 'now' ? 'now' : 'idle');
        if (!left) throw new Refused({ say: 'error.unsupported' });
        return left;
      },
      answer: (viewer, params) => answerAsk({ asks, list, receipts }, viewer, params),
      setup: (viewer, params) => {
        settings.setup(params);
        this.hostChanged();
        return audience.host();
      },
    };
  }

  /** Conversations with a turn that runs, or a message that is about to start one. */
  turns(): number {
    return new Set([...this.runs.own().map(({ key }) => key), ...this.routes.busy, ...this.post.keys()]).size + this.creating;
  }

  /** Ends running turns, as a stop of the user does. */
  interrupt(): Promise<void> {
    return this.sending.interrupt();
  }

  /**
   * From here on every command is refused and no waiting message goes out. Resolves when the open answers are out
   * and the messages on their way have arrived, so that their receipts can still be written.
   */
  async close(): Promise<void> {
    this.routes.isClosing = true;
    this.deliver.stop();
    await Promise.allSettled([...this.open, ...this.post.keys().map((key) => this.post.settled(key))]);
  }

  /** Lets go of the Agents. */
  async stop(): Promise<void> {
    this.routes.isClosing = true;
    this.isStopped = true;
    for (const part of [this.rounds, this.deliver, this.convs, this.pages, this.runs, this.list, this.audience]) part.stop();
    await Promise.allSettled(this.options.backends.map((backend) => backend.stop()));
  }
}
