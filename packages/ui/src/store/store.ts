// The one state of the page over all its sources. Phone, desktop and web share it, so it knows only `UiHost` and
// `Source`. Whatever a source does or fails to do stays with that source.
import {
  type Access, type Command, type Draft, type Echo, levelOf, type Open, type Params, Refused, type Result, type Seat, scopedId, type Source,
  type SourceEvent, type Text, type UiHost,
} from '@clawket/inbox';
import { releasePictures } from './bytes';
import { Conversations } from './conversations';
import { Covers } from './cover';
import { Drafts, NEW } from './drafts';
import { isUnsettled, sourceOfEcho } from './echoes';
import { eventIn, sourceOf } from './ids';
import { createKeep, type Keep } from './keep';
import { countsOf, merge, twins } from './merge';
import { Outbox, whyOf } from './outbox';
import { Prefs } from './prefs';
import { Report } from './report';
import { askSource, Requests } from './requests';
import { announced, Held, PATIENCE } from './sources';
import { Shared, type State } from './state';
import { TakeBack } from './take-back';
import { Viewing } from './viewing';

const TOAST_FOR = 2_600;

const byKey = (echoes: readonly Echo[]): State['echoes'] => {
  const all: Record<string, Echo[]> = {};
  for (const echo of echoes) (all[echo.key ?? NEW] ??= []).push(echo);
  return all;
};

export class Store {
  readonly prefs: Prefs;
  private readonly shared: Shared;
  private held: readonly Held[] = [];
  private readonly offs = new Map<Held, () => void>();
  private readonly ages = new Map<Held, ReturnType<typeof setTimeout>>();
  /** What the shell wants opened, until its source is there. */
  private pending?: Open;
  /** What was open when the page ended, until its source is there. */
  private place?: string;
  private toastTimer?: ReturnType<typeof setTimeout>;

  private readonly requests = new Requests();
  private readonly off: () => void;
  private readonly keep: Keep;
  private readonly report: Report;
  private readonly drafts: Drafts;
  private readonly outbox: Outbox;
  private readonly takeBack: TakeBack;
  private readonly conversations: Conversations;
  private readonly viewing: Viewing;
  private readonly covers: Covers;

  constructor(private readonly host: UiHost, sources: readonly Source[] = []) {
    const { access, last, open, prefs } = host;
    const keep = this.keep = createKeep(host);
    this.shared = new Shared({
      ready: true, sources: [], rows: [], counts: { mine: 0, working: 0 }, seats: [], convs: {}, errors: {}, echoes: {},
      drafts: last?.drafts ?? {}, prefs, access, pairs: [],
    }, () => this.list());
    const change: Shared['change'] = (part, isList) => this.shared.change(part, isList);
    this.report = new Report(host, keep);
    this.prefs = new Prefs(host, keep, (all) => change({ prefs: all }));
    this.drafts = new Drafts(keep, host, (drafts) => change({ drafts }));
    this.conversations = new Conversations({
      host, keep,
      held: this.heldOf,
      viewed: () => this.viewing?.key,
      mayRefresh: (key) => this.viewing.mayRefresh(key),
      read: this.read,
      mayRead: (key) => {
        const item = this.heldOf(key)?.item(key) ?? this.conversations.get(key)?.item;
        return item !== undefined && !this.now().access.loading && levelOf(this.now().access, item) === 'open';
      },
      isLeaving: (nonce) => this.takeBack.isLeaving(nonce),
      accepted: (conv) => {
        this.viewing.wasRead(conv.key);
        this.outbox.accepted(conv);
      },
      changed: (convs, errors, isRow) => change({ convs, errors }, isRow),
    });
    this.outbox = new Outbox({
      host, keep, drafts: this.drafts,
      held: this.byId,
      conv: this.conversations.get,
      ask: this.ask,
      toast: this.toast,
      changed: (echoes) => change({ echoes: byKey(echoes) }, true),
    });
    this.takeBack = new TakeBack(this.outbox, this.conversations, this.drafts, {
      ask: this.ask, toast: this.toast, isGone: this.isGone,
      batch: (work) => this.shared.batch(work),
      reread: (key) => this.viewing.reread(key),
    });
    this.viewing = new Viewing({
      host, keep, conversations: this.conversations,
      held: this.heldOf,
      access: () => this.now().access,
      hasText: (key) => this.drafts.now()[key] !== undefined || this.unsettled().has(key),
      guard: this.guard,
      failed: (key) => {
        this.toast(this.now().errors[key] ?? { say: 'route.gone' });
        this.viewing.close();
      },
      changed: (openKey) => change({ openKey }, true),
    });
    this.covers = new Covers({
      host, prefs: this.prefs, access: () => this.now().access,
      held: () => this.held,
      openKey: () => this.viewing.key,
      isBusy: ({ source: { id } }) => this.outbox.isBusy(id)
        || [this.viewing.key, ...this.unsettled().keys()].some((key) => key !== undefined && sourceOf(key) === id),
      mark: (key, what, at) => void this.settle(key, what, at).catch(() => undefined),
      draft: (key) => this.drafts.now()[key],
      setDraft: (key, draft) => this.drafts.set(key, draft, true),
      changed: () => this.shared.listChanged(),
    });
    change({ convs: this.conversations.now(), echoes: byKey(this.outbox.echoes.now()) });
    let paired = new Set(host.links.map((link) => link.id));
    this.off = host.on((message) => {
      if (message.t === 'access') this.permit(message.access);
      else if (message.t === 'links') {
        const latest = new Set(message.links.map((link) => link.id));
        for (const id of paired) if (!latest.has(id)) this.unpaired(id);
        paired = latest;
      }
      else if (message.t === 'active') this.wake(message.on);
      else if (message.t === 'trim') this.conversations.trim(1);
      else if (message.t === 'nested') {
        for (const held of this.held) held.leaveOut(message.native);
        this.shared.listChanged();
      }
      else if (message.t === 'open') this.arrive(message.open);
      else if (message.t === 'draft') {
        this.drafts.hear(message.key, message.draft);
        // The native registry can finish restoring text after the linked computer first connects.
        if (this.heldOf(message.key)?.source.kind === 'connection') this.shared.listChanged();
      }
      else if (message.t === 'pref') this.prefs.hear(message.name, message.value);
    });
    // Never the conversation of the last time first, when another one was asked for.
    this.place = open?.do === 'conv' ? undefined : last?.ui.key;
    this.use(sources);
    if (open) this.arrive(open);
  }

  now = (): State => this.shared.now();
  watch: Shared['watch'] = (watcher) => this.shared.watch(watcher);

  /** The sources from now on, in their order. What was read from one that is gone goes with it; drafts stay. */
  use(sources: readonly Source[]): void {
    this.shared.batch(() => {
      const before = this.held;
      this.held = sources.map((source) => before.find((held) => held.source === source) ?? this.add(source, before));
      for (const old of before) if (!this.held.includes(old)) this.end(old);
      // Also what the last page left for one that was removed since.
      for (const id of new Set(this.outbox.echoes.now().map(sourceOfEcho))) {
        if (id !== undefined && this.isGone(id)) this.outbox.forget(id);
      }
      this.shared.listChanged();
    });
    for (const held of this.held) {
      if (this.offs.has(held)) continue;
      this.offs.set(held, () => undefined);
      this.guard(held, () => {
        this.offs.set(held, held.source.on((event) => this.hear(held, event)));
        held.source.start();
      }, () => this.hear(held, { t: 'down', why: 'away' }));
    }
    if (this.place !== undefined && this.heldOf(this.place)) this.open(this.place, 'page');
    if (this.pending) this.arrive(this.pending);
  }

  /**
   * Puts a conversation on screen. The user's own tap, or an `Open` of the shell, also reads it. The page itself
   * reads none of a 3.x connection, because that starts the Agent on the computer.
   */
  open(key: string, by: 'user' | 'page' = 'user'): void {
    this.place = undefined;
    if (this.pending && by === 'user') {
      // The user is somewhere else by now.
      this.pending = undefined;
      this.host.send({ t: 'opened' });
    }
    this.shared.batch(() => this.viewing.open(this.standIn(key), by));
  }

  close(): void {
    this.place = undefined;
    this.shared.batch(() => this.viewing.close());
  }

  /** A confirmed permission change may have opened a previously blocked sending route. */
  refresh = (key: string): Promise<void> => this.conversations.reload(key);

  /** Reads the turns before the first one, if there are any. */
  older = (key: string): Promise<void> => this.conversations.older(key);
  /** What stands in the composer of a conversation, or under `new`. Without a draft the user has deleted it. */
  draft = (key: string, draft?: Draft): void => this.drafts.set(key, draft);
  /** New words from a share or widget join a draft before the shell can forget them. */
  addDraft = (key: string, draft: Draft): void => this.drafts.add(key, draft);
  send: Outbox['send'] = (key, message) => this.outbox.send(key, message);
  create: Outbox['create'] = (beginning) => this.outbox.create(beginning);
  retry: Outbox['retry'] = (nonce) => this.outbox.retry(nonce);
  again: TakeBack['again'] = (key, nonce) => this.takeBack.again(key, nonce);
  edit: TakeBack['edit'] = (key, nonce) => this.takeBack.edit(key, nonce);
  discard: TakeBack['discard'] = (key, nonce) => this.takeBack.discard(key, nonce);

  /** Something the user wrote would be lost with this page, where the shell keeps nothing. */
  hasUnsent = (): boolean => Object.keys(this.drafts.now()).length > 0 || this.outbox.echoes.now().some(isUnsettled);

  /** One command, with ids as the page has them. Rejects with `Refused`. */
  ask = async <C extends Command>(source: string, name: C, params: Params<C>): Promise<Result<C>> => {
    const held = this.byId(source);
    if (!held) throw new Refused({ say: 'error.offline' });
    if (name !== 'list') return askSource(held, name, params);
    const list = this.requests.follow(held, 'list', params as Params<'list'>, ({ asOf, items }, since) => this.shared.batch(() => {
      held.page(items, asOf);
      this.shared.listChanged();
      for (const event of since) this.apply(held, event);
    }));
    return list as Promise<Result<C>>;
  };

  /** The same for a tap: what goes wrong is said, and where nobody knows what became of it the page looks again. */
  async act<C extends Command>(source: string, name: C, params: Params<C>): Promise<Result<C> | undefined> {
    try {
      return await this.ask(source, name, params);
    } catch (error) {
      const why = whyOf(error);
      if (why.say === 'error.uncertain' && 'key' in params && typeof params.key === 'string') this.viewing.reread(params.key);
      this.toast(why);
      return undefined;
    }
  }

  /**
   * Shown at once, and taken back when its source refuses. `at`: the time of the row the user saw, so that a newer
   * reply is not put away with it. A row that only a search has found has to bring it.
   */
  async mark(key: string, what: Params<'mark'>['what'], at = this.heldOf(key)?.item(key)?.at): Promise<void> {
    if (at === undefined) return;
    try {
      await this.settle(key, what, at);
    } catch (error) {
      // Reading is no tap, and the row still says that there is something new.
      if (what !== 'read') this.toast(whyOf(error));
    }
  }

  toast = (text: Text): void => {
    clearTimeout(this.toastTimer);
    this.shared.change({ toast: text });
    this.toastTimer = setTimeout(() => this.shared.change({ toast: undefined }), TOAST_FOR);
  };

  /** A shell action can replace this page before the draft debounce has run. */
  saveNow(): void { this.keep.flush(); }

  /** Ends all it does. The sources are stopped, and nothing is forgotten. */
  stop(): void {
    this.saveNow();
    this.off();
    clearTimeout(this.toastTimer);
    for (const part of [this.viewing, this.covers, this.conversations, this.outbox]) part.stop();
    for (const held of this.held) this.quit(held);
  }

  private byId = (id: string): Held | undefined => this.held.find(({ source }) => source.id === id);
  private heldOf = (key: string): Held | undefined => this.byId(sourceOf(key) ?? '');
  /** It was removed, and is not only late. */
  private isGone = (id: string): boolean => !this.byId(id) && !announced(this.host).includes(id);

  private add(source: Source, before: readonly Held[]): Held {
    // The same computer over a new connection goes on where the last one ended.
    const last = before.find((held) => held.source.id === source.id)?.now();
    const kept = last?.whole && last.me ? { host: last.whole, me: last.me, items: [...last.items], asOf: last.asOf } : this.host.last?.lists[source.id];
    const held = new Held(source, kept, this.host.native);
    this.age(held);
    return held;
  }

  private quit(held: Held): void {
    held.isRemoved = true;
    this.requests.forget(held);
    this.guard(held, () => this.offs.get(held)?.());
    this.offs.delete(held);
    clearTimeout(this.ages.get(held));
    this.ages.delete(held);
    this.guard(held, () => held.source.stop());
  }

  /** The shell confirms removing a pairing only after the page has offered local drafts for copying.
   * Losing a source temporarily or returning to a 3.x connection is not a removal. */
  private unpaired(id: string): void {
    const held = this.byId(id);
    if (held && held.source.kind !== 'link') return;
    this.shared.batch(() => {
      if (this.viewing.key && sourceOf(this.viewing.key) === id) this.viewing.close();
      this.saveNow();
      for (const key of Object.keys(this.drafts.now())) {
        if (sourceOf(key) === id) this.drafts.hear(key);
      }
      this.outbox.remove(this.outbox.echoes.of(id).map(({ nonce }) => nonce));
      this.conversations.forget(id);
    });
  }

  private end(held: Held): void {
    const { id } = held.source;
    this.quit(held);
    releasePictures(held.source);
    this.shared.change({ pairs: this.now().pairs.filter(({ source }) => source !== id) });
    if (this.byId(id)) {
      this.outbox.fall(id);
      this.conversations.lapse(id, false);
      return;
    }
    this.outbox.forget(id);
    this.viewing.end(held);
    this.conversations.forget(id);
    this.covers.forget(id);
    this.report.forget(id);
  }

  private hear(held: Held, raw: SourceEvent): void {
    if (held.isRemoved) return;
    this.guard(held, () => {
      const event = eventIn(held.source.id, raw);
      this.requests.heard(held, event);
      this.shared.batch(() => this.apply(held, event));
    });
  }

  private apply(held: Held, event: SourceEvent): void {
    const { id } = held.source;
    const wasLive = held.isLive;
    held.take(event);
    this.conversations.take(event);
    if (event.t !== 'live') this.shared.listChanged();
    switch (event.t) {
      case 'hello':
        if (held.isLive) this.rise(held, event.more === true);
        if (this.pending?.do === 'conv' && this.heldOf(this.pending.key) === held) this.arrive(this.pending);
        return;
      case 'down':
        this.age(held);
        if (wasLive) this.outbox.fall(id);
        this.lapse(held);
        return;
      case 'conv':
        if (this.conversations.accept(event.conv)) held.refresh(event.conv.item, event.conv.asOf);
        return;
      case 'gone':
        // Gone before it was read: there is nothing to stay for.
        if (event.key === this.viewing.key && !this.viewing.row()) this.viewing.close();
        return;
      case 'touch':
        this.viewing.reread(event.key);
        return;
      case 'sent':
        this.outbox.settled(event.nonce, event.to);
        return;
      case 'host': case 'item': case 'items':
        this.conversations.readAhead(held);
        return;
      case 'pair': {
        const { t: _, ...ask } = event;
        this.shared.change({ pairs: [...this.now().pairs.filter((pair) => pair.id !== ask.id || pair.source !== id), { ...ask, source: id }] });
        return;
      }
      case 'paired':
        this.shared.change({ pairs: this.now().pairs.filter((pair) => pair.id !== event.id || pair.source !== id) });
        return;
      default:
    }
  }

  /** Everything is current again, and nothing from before is. */
  private rise(held: Held, hasMore: boolean): void {
    const { id } = held.source;
    clearTimeout(this.ages.get(held));
    // It says again who asks.
    this.shared.change({ pairs: this.now().pairs.filter(({ source }) => source !== id) });
    this.conversations.lapse(id, false);
    this.guard(held, () => held.source.front(this.viewing.isActive));
    this.viewing.rise(held, hasMore);
    this.outbox.rise(held);
    this.conversations.readAhead(held, { anew: true });
  }

  /** Nothing of a source is current any more, and once it counts as old nobody waits for it either. */
  private lapse(held: Held): void {
    const { phase, source: { id } } = held;
    this.conversations.lapse(id, phase === 'old');
    if (phase === 'old') this.outbox.lapse(id);
  }

  private age(held: Held): void {
    clearTimeout(this.ages.get(held));
    if (held.phase !== 'starting' || !this.viewing.isActive) return;
    this.ages.set(held, setTimeout(() => this.shared.batch(() => {
      if (held.phase === 'starting') return this.age(held);
      this.lapse(held);
      this.shared.listChanged();
    }), PATIENCE - (Date.now() - held.downAt!)));
  }

  private wake(on: boolean): void {
    this.viewing.isActive = on;
    if (!on) this.keep.flush();
    this.shared.batch(() => {
      for (const held of this.held) {
        held.sleep(!on);
        if (on) this.age(held);
        this.guard(held, () => held.source.front(on));
      }
      this.outbox.wake(on);
      if (on) this.viewing.look();
      this.shared.listChanged();
    });
  }

  private permit(access: Access): void {
    this.shared.batch(() => {
      this.shared.change({ access }, true);
      // What has just been bought is on screen already, and its source may connect only once it hears of that.
      if (this.viewing.isActive) this.viewing.look();
      this.viewing.read();
      for (const held of this.held) if (held.isLive) this.conversations.readAhead(held);
    });
  }

  /** What a notification, a widget or a link leads to. It counts as opened by the user. Other pages take the rest. */
  private arrive(open: Open): void {
    this.pending = undefined;
    if (open.do === 'home') this.close();
    else if (open.do === 'conv' && this.heldOf(open.key)) {
      const key = this.standIn(open.key);
      const held = this.heldOf(key);
      // A notification may precede the first list. Only then does a saved connection say who reads its threads.
      if (held?.source.kind === 'connection' && !held.host) {
        this.pending = open;
        return;
      }
      if (open.draft) this.drafts.add(key, { text: open.draft });
      if (held?.source.kind === 'connection' && !held.host?.can.conv) {
        this.host.send({ t: 'page', page: { name: 'thread', key } });
      } else this.open(key);
    } else {
      if (open.do === 'conv') this.pending = open;
      return;
    }
    this.host.send({ t: 'opened' });
  }

  /** Where the conversation of a covered 3.x connection is now. */
  private standIn(key: string): string {
    const old = this.heldOf(key);
    const link = old && this.byId(this.covers.by(old.source.id) ?? '');
    if (!link) return key;
    return twins([old.now(), link.now()]).find(([item]) => item.key === key)?.[1].key ?? key;
  }

  private read = async (key: string, options: { cursor?: string; ahead?: true }, accept: (conv: Result<'conv'>) => void): Promise<void> => {
    const held = this.heldOf(key);
    if (!held) throw new Refused({ say: 'error.offline' });
    await this.requests.follow(held, 'conv', { key, ...options }, (conv, since) => this.shared.batch(() => {
      if (conv.key !== key) throw new Refused({ say: 'error.other' });
      accept(conv);
      if (options.cursor === undefined) held.refresh(conv.item, conv.asOf);
      this.shared.listChanged();
      for (const event of since) this.apply(held, event);
    }));
  };

  private async settle(key: string, what: Params<'mark'>['what'], at: number): Promise<void> {
    const held = this.heldOf(key);
    if (!held) return;
    const settle = held.mark(key, what, at);
    this.shared.listChanged();
    let isDone = false;
    try {
      await askSource(held, 'mark', { key, what, at });
      isDone = true;
    } finally {
      settle(isDone);
      this.shared.listChanged();
    }
  }

  /** Messages that have not arrived for certain, by conversation. */
  private unsettled(): Map<string, number> {
    const all = new Map<string, number>();
    const add = (key: string | undefined, count = 0) => key !== undefined && count && all.set(key, (all.get(key) ?? 0) + count);
    const convs = this.conversations.now();
    for (const held of this.held) for (const { key, queued } of held.now().items) if (!convs[key]) add(key, queued);
    for (const { key, queued, unsure } of Object.values(convs)) add(key, queued.length + unsure.length);
    for (const echo of this.outbox.echoes.now()) if (isUnsettled(echo)) add(echo.key, 1);
    return all;
  }

  /** A source that breaks its promise is the only one that suffers. */
  private guard = (held: Held, work: () => void, failed?: () => void): void => {
    try {
      work();
    } catch {
      this.host.send({ t: 'log', code: `source.${held.source.kind}` });
      failed?.();
    }
  };

  private list(): Partial<State> {
    // It may mark rows and copy drafts, which belongs to the same list.
    this.covers.look();
    const { access, seats, sources: before } = this.now();
    const now = this.held.filter(({ source }) => this.covers.by(source.id) === undefined).map((held) => held.now());
    const isSame = now.length === before.length && now.every((view, index) => view === before[index]);
    const sources = isSame ? before : now;
    const rows = merge(sources, access, this.unsettled(), this.viewing.key);
    const counts = countsOf(rows);
    this.report.tell(rows, counts, sources);
    return {
      sources, rows, counts,
      ready: sources.every(({ host, phase }) => phase === 'old' || (phase === 'live' && host?.ready)),
      seats: isSame ? seats : sources.flatMap((source) =>
        source.host?.agents.map((seat) => ({ id: scopedId(source.id, seat.id), seat, source })) ?? []),
      opened: this.viewing.row(),
    };
  }
}
