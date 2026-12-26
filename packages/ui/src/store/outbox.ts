// Messages of this device from the moment they are sent until a conversation shows them. A message goes to its own
// source only, under one nonce, and is given to it again only where that cannot make two of it.
import {
  type Agree, type Command, type Delivered, type Echo, type Fate, type Params, type Pic, Refused, type Result, type Say, type Source,
  type Text, type UiHost,
} from '@clawket/inbox';
import { newNonce, pack } from './bytes';
import type { Shown } from './conversations';
import { type Drafts, NEW } from './drafts';
import { Echoes, isDelivered, isUnsettled, shownBy, sourceOfEcho } from './echoes';
import { Fates } from './fates';
import { sourceOf } from './ids';
import type { Keep } from './keep';
import { type Held, PATIENCE } from './sources';

/** After this long only its source can say what became of a message. */
const REPEATS_FOR = 10 * 60_000;
/** A source notices that its connection is gone up to this long after the answer was lost. */
const NOTICED_WITHIN = 5_000;
/** Refused before anything was sent, for a reason that asks the user to decide again: text and files go back. */
const STAYS = [
  'error.queueFull', 'error.appBusy', 'error.appStayed', 'error.textOnly', 'route.askFirst',
  // Its nonce was given up, so nothing can go out under it any more.
  'error.handled',
];

export interface Message {
  text: string;
  pics?: Pic[];
  skill?: string;
  /** Where a run is live it guides that run, unless the user wants to wait. */
  as?: 'steer' | 'wait';
  agree?: Agree;
}
/** Ids as the page has them: `agent` is a scoped seat, `from` a page key. */
export type Beginning = Omit<Params<'create'>, 'nonce' | 'files'> & { pics?: Pic[] };
/** What became of a message at first. Without `refused` it is on its way, and its `Echo` says how it goes on. */
export interface Outcome {
  /** The conversation it is in, as soon as that is known. */
  key?: string;
  refused?: Text;
}

/** What is known only as long as the page runs. */
interface Flight {
  how: Pick<Message, 'agree' | 'as' | 'skill'>;
  /** Counts how often its source got it. Only the newest answer can say that it failed. */
  tries: number;
  isOpen?: boolean;
  /** Not given to its source, which is down: it goes out when that comes back. */
  isWaiting?: boolean;
  /** The connection ended before the answer came. */
  isLost?: boolean;
  /** Given again after that. Only its source can say from here on that it did not go out. */
  isRepeated?: boolean;
  /** When its source could not tell what became of it. */
  unsureAt?: number;
  timer?: ReturnType<typeof setTimeout>;
  done?: (outcome: Outcome) => void;
}

export interface OutboxParts {
  host: UiHost;
  keep: Keep;
  drafts: Drafts;
  held(source: string): Held | undefined;
  conv(key: string): Shown | undefined;
  /** Parameters and result in the page's form. */
  ask<C extends Command>(source: string, name: C, params: Params<C>): Promise<Result<C>>;
  /** A sentence for a moment. */
  toast(text: Text): void;
  changed(echoes: readonly Echo[]): void;
}

export const whyOf = (error: unknown): Say => (error instanceof Refused ? error.why : { say: 'error.other' });

export class Outbox {
  readonly echoes: Echoes;
  private readonly flights = new Map<string, Flight>();
  /** Delivered for certain, and its source may have forgotten the nonce: then no turn will ever carry it. */
  private readonly certain = new Set<string>();
  private readonly fates: Fates;
  private isAwake = true;

  constructor(private readonly parts: OutboxParts) {
    this.echoes = new Echoes(parts.host, parts.keep, parts.changed);
    this.fates = new Fates(parts.ask, (nonce, fate) => this.fated(nonce, fate));
  }

  /** Takes over the text of the composer. */
  send(key: string, { pics = [], text, ...how }: Message): Promise<Outcome> {
    return this.begin({ nonce: newNonce(), key, text, pics, ...this.parts.drafts.shares(key, text, pics), at: Date.now(), state: 'sending' }, how, key);
  }

  create({ pics = [], ...rest }: Beginning): Promise<Outcome> {
    const nonce = newNonce();
    return this.begin({ nonce, create: { ...rest, nonce }, text: rest.text, pics,
      ...this.parts.drafts.shares(rest.from ?? NEW, rest.text, pics), at: Date.now(), state: 'sending' }, {}, rest.from ?? NEW);
  }

  /** The same message under its own nonce, after it was proven that it did not go out. */
  retry(nonce: string): Promise<Outcome> {
    const echo = this.echoes.find(nonce);
    if (echo?.state !== 'failed') return Promise.resolve({});
    // The run it was meant to guide may be over, and an agreement counts for one time only.
    const { as, skill } = this.flights.get(nonce)?.how ?? {};
    this.echoes.put({ ...echo, state: 'sending', at: Date.now(), why: undefined, to: undefined });
    return this.fly(nonce, { skill, ...(as === 'wait' && { as }) });
  }

  /** A `hello`: what waited goes out, what was cut off is repeated once, and about all others the source is asked. */
  rise(source: Held): void {
    const doubtful: string[] = [];
    for (const echo of this.echoes.of(source.source.id)) {
      const { at, nonce, state } = echo;
      const flight = this.flights.get(nonce);
      if (state === 'failed') continue;
      if (flight?.isWaiting) this.give(nonce, flight);
      else if (flight?.isLost && !flight.isRepeated && Date.now() - at < REPEATS_FOR) {
        flight.isRepeated = true;
        this.give(nonce, flight);
      } else if (!flight?.isOpen || flight.isLost) doubtful.push(nonce);
    }
    this.fates.forget(source.source.id);
    void this.fates.inquire(source, doubtful);
  }

  fall(source: string): void {
    for (const { nonce, state } of this.echoes.of(source)) {
      const flight = this.flights.get(nonce);
      if (!flight) continue;
      const wasJustLost = state === 'unsure' && Date.now() - (flight.unsureAt ?? 0) < NOTICED_WITHIN;
      if (flight.isOpen || wasJustLost) this.lose(nonce, flight);
    }
  }

  /** 20 s without its source, or without it for good. What the last page left under way is no longer simply on its way. */
  lapse(source: string): void {
    for (const echo of this.echoes.of(source)) {
      if (echo.state === 'sending' && !this.flights.has(echo.nonce)) this.echoes.put({ ...echo, state: 'unsure', to: 'unsure' });
    }
  }

  /** Whether a message to this source has not arrived for certain. */
  isBusy = (source: string): boolean => this.echoes.of(source).some(isUnsettled);

  /** `sent`: a queued or unsure message is settled. */
  settled(nonce: string, to: Delivered): void {
    const flight = this.flights.get(nonce);
    if (to !== 'unsure') return this.arrive(nonce, to);
    const echo = this.echoes.find(nonce);
    if (echo) this.echoes.put({ ...echo, to, state: 'unsure' });
    if (flight) this.quiet(flight);
  }

  /** A conversation shows these messages itself now, so the copy goes in the same moment. */
  accepted(conv: Shown): void {
    const shown = shownBy(conv);
    const isAtRest = !conv.live && conv.item.state !== 'run';
    this.remove(this.echoes.of(sourceOf(conv.key)).flatMap((echo) => {
      if ((echo.shares?.length || echo.create) && shown.has(echo.nonce)) {
        // A queue entry is still retractable. Keep the receipt with its nonce until there is proof.
        if (!conv.turns.some(({ me }) => me?.nonce === echo.nonce && !me.wait)) {
          if (echo.shares?.length || (echo.create && !echo.key)) return [];
        } else {
          const received = this.received(echo);
          // A source may send the first turn before answering create. Give the phone the confirmed
          // key and original nonce together before the conversation retires this echo.
          if (echo.create && (!echo.key || !isDelivered(echo)) && (!echo.key || echo.key === conv.key)) {
            this.echoes.put({ ...received, key: conv.key, state: 'sent', to: 'sent', why: undefined });
          }
        }
      }
      return shown.has(echo.nonce) || (isAtRest && echo.key === conv.key && isDelivered(echo) && this.certain.has(echo.nonce))
        ? [echo.nonce] : [];
    }), conv.key);
  }

  /** The source is no longer one of the page. Its messages are kept, for it may be paired again. */
  forget(source: string): void {
    this.fates.forget(source);
    this.lapse(source);
    for (const { nonce } of this.echoes.of(source)) {
      const flight = this.flights.get(nonce);
      if (!flight) continue;
      if (flight.isWaiting) this.expire(nonce, flight);
      else if (flight.isOpen || flight.isLost) this.doubt(nonce, flight);
      // An answer that still comes can say that it was sent, and nothing else.
      flight.tries += 1;
    }
  }

  /** No time that passes while the page is off the screen counts: a phone may have frozen it. */
  wake(on: boolean): void {
    this.isAwake = on;
    for (const [nonce, flight] of this.flights) if (flight.isWaiting || flight.isLost) this.arm(nonce, flight);
  }

  stop(): void {
    this.fates.stop();
    for (const { timer } of this.flights.values()) clearTimeout(timer);
  }

  /** Asks what became of one. While its source is away the next `hello` does. */
  inquire(nonce: string): void {
    const echo = this.echoes.find(nonce);
    const source = echo && this.parts.held(sourceOfEcho(echo) ?? '');
    if (source?.isLive) void this.fates.inquire(source, [nonce]);
  }

  /** Kept before anything goes out. */
  begin(echo: Echo, how: Flight['how'] = {}, composer?: string): Promise<Outcome> {
    if (!this.echoes.add(echo)) {
      // A retry may have released its previous nonce already. Put it back without replacing newer text.
      if (!composer) this.parts.drafts.add(echo.key ?? echo.create?.from ?? NEW, echo);
      const refused = { say: 'error.tooLarge' };
      this.parts.toast(refused);
      return Promise.resolve({ refused });
    }
    const sent = this.fly(echo.nonce, how);
    if (composer) this.empty(composer, echo.text);
    return sent;
  }

  /** What was sent is no draft any more. Something else that is written there stays. */
  private empty(composer: string, text: string): void {
    const { drafts } = this.parts;
    if (drafts.now()[composer]?.text.trim() === text.trim()) drafts.set(composer);
  }

  private fly(nonce: string, how: Flight['how']): Promise<Outcome> {
    clearTimeout(this.flights.get(nonce)?.timer);
    return new Promise((done) => {
      const flight: Flight = { how, tries: 0, done };
      this.flights.set(nonce, flight);
      this.give(nonce, flight);
    });
  }

  private give(nonce: string, flight: Flight): void {
    const echo = this.echoes.find(nonce);
    if (!echo) return;
    const source = this.parts.held(sourceOfEcho(echo) ?? '');
    if (echo.state !== 'sending') this.echoes.put({ ...echo, state: 'sending', why: undefined });
    flight.isLost = false;
    if (!source?.isLive) return this.wait(nonce, flight);
    this.quiet(flight);
    flight.isOpen = true;
    flight.tries += 1;
    const { tries } = flight;
    const isNewest = () => flight.tries === tries && this.flights.get(nonce) === flight;
    void this.hand(source.source, echo, flight.how).then(
      (result) => {
        if (isNewest()) flight.isOpen = false;
        this.answered(nonce, flight, result, isNewest());
      },
      (error: unknown) => {
        if (!isNewest()) return;
        flight.isOpen = false;
        this.refused(nonce, flight, error);
      },
    );
  }

  private async hand(source: Source, { create, key, nonce, pics, text }: Echo, how: Flight['how']): Promise<{ key?: string } & Result<'send'>> {
    const { ask, conv, host } = this.parts;
    const { id } = source;
    for (let isAgain = false; ; isAgain = true) {
      let files;
      try {
        files = pics.length ? { files: await pack(host, source, pics, (part) => ask(id, 'upload', part)) } : {};
      } catch (error) {
        // The message itself has not been written, whatever happened to a part of a file.
        const why = whyOf(error);
        throw new Refused(why.say === 'error.uncertain' ? { say: 'error.uploadGone' } : why);
      }
      try {
        if (create) return await ask(id, 'create', { ...create, ...files, nonce });
        const as = how.as ?? (conv(key!)?.route.how === 'steer' ? 'steer' : undefined);
        return await ask(id, 'send', { key: key!, text, nonce, ...files, ...how, ...(as && { as }) });
      } catch (error) {
        if (isAgain || whyOf(error).say !== 'error.uploadGone') throw error;
      }
    }
  }

  private answered(nonce: string, flight: Flight, { key, received, to }: { key?: string } & Result<'send'>, isNewest: boolean): void {
    if (to !== 'unsure') return this.arrive(nonce, to, key);
    const echo = this.echoes.find(nonce);
    if (!isNewest || echo?.state !== 'sending') return;
    if (key !== undefined && echo.key === undefined) this.echoes.put({ ...echo, key });
    if (!received && (flight.isLost || !this.parts.held(sourceOfEcho(echo)!)?.isLive)) return this.lose(nonce, flight);
    this.doubt(nonce, flight);
    if (received) flight.unsureAt = undefined;
  }

  private received(echo: Echo): Echo {
    if (!echo.shares?.length) return echo;
    for (const { id } of echo.shares) this.parts.host.send({ t: 'share/sent', id });
    const { shares: _, ...rest } = echo;
    return rest;
  }

  /** Its source has it. Nothing that comes later can say anything else. */
  private arrive(nonce: string, to: Delivered, key?: string): void {
    const echo = this.echoes.find(nonce);
    if (echo) this.echoes.put({ ...(to === 'sent' || to === 'steered' ? this.received(echo) : echo), state: 'sent', to, why: undefined, ...(echo.key === undefined && key !== undefined && { key }) });
    const flight = this.flights.get(nonce);
    if (!flight) return;
    this.quiet(flight);
    flight.isLost = false;
    this.finish(nonce, flight, { key });
  }

  private refused(nonce: string, flight: Flight, error: unknown): void {
    const echo = this.echoes.find(nonce);
    if (echo?.state !== 'sending') return;
    // Any other failure than a `Refused` says nothing about what became of it.
    if (!(error instanceof Refused) || error.why.say === 'error.uncertain') {
      return this.answered(nonce, flight, { to: 'unsure' }, true);
    }
    const { why } = error;
    if (why.say === 'error.offline') return this.wait(nonce, flight);
    if (STAYS.includes(why.say)) {
      this.finish(nonce, flight, { refused: why });
      this.takeBack(echo);
      this.parts.toast(why);
      return;
    }
    this.echoes.put({ ...echo, state: 'failed', why });
    this.finish(nonce, flight, { refused: why });
  }

  private takeBack({ key, nonce, pics, text, shares, create }: Echo): void {
    this.parts.drafts.add(key ?? create?.from ?? NEW, { text, pics, shares });
    this.remove([nonce]);
  }

  /** Not given to its source. It goes out if that comes back soon, and nobody has to think about it. */
  private wait(nonce: string, flight: Flight): void {
    this.quiet(flight);
    flight.isWaiting = true;
    this.arm(nonce, flight);
  }

  private arm(nonce: string, flight: Flight): void {
    clearTimeout(flight.timer);
    if (this.isAwake) flight.timer = setTimeout(() => (flight.isWaiting ? this.expire(nonce, flight) : this.doubt(nonce, flight)), PATIENCE);
  }

  private expire(nonce: string, flight: Flight): void {
    if (flight.isRepeated) return this.doubt(nonce, flight);
    this.quiet(flight);
    const echo = this.echoes.find(nonce);
    const why: Say = { say: 'error.offline' };
    if (echo) this.echoes.put({ ...echo, state: 'failed', why });
    this.finish(nonce, flight, { refused: why });
  }

  /** Cut off: it may have arrived. For a while the connection may come back and tell. */
  private lose(nonce: string, flight: Flight): void {
    if (flight.isLost) return;
    this.quiet(flight);
    flight.isLost = true;
    const echo = this.echoes.find(nonce);
    if (echo?.state === 'unsure') this.echoes.put({ ...echo, state: 'sending', to: undefined });
    this.arm(nonce, flight);
  }

  private doubt(nonce: string, flight: Flight): void {
    this.quiet(flight);
    flight.unsureAt = Date.now();
    const echo = this.echoes.find(nonce);
    if (echo?.state === 'sending') this.echoes.put({ ...echo, state: 'unsure', to: 'unsure' });
    this.finish(nonce, flight);
  }

  private quiet(flight: Flight): void {
    clearTimeout(flight.timer);
    flight.isWaiting = false;
  }

  private finish(nonce: string, flight: Flight, { key = this.echoes.find(nonce)?.key, refused }: Outcome = {}): void {
    flight.done?.({ ...(key !== undefined && { key }), ...(refused !== undefined && { refused }) });
    flight.done = undefined;
  }

  /** Returns whether it is worth asking again. */
  private fated(nonce: string, { key, state, to }: Fate): boolean {
    const echo = this.echoes.find(nonce);
    // Its answer came first.
    if (!echo || echo.state === 'failed' || this.flights.get(nonce)?.isWaiting) return false;
    if (state === 'started') return true;
    const flight = this.flights.get(nonce);
    if (flight) {
      flight.isLost = false;
      this.quiet(flight);
    }
    const named = echo.key === undefined && key !== undefined ? { ...echo, key } : echo;
    if (state === 'closed') {
      // It was taken back, and the page ended before the text was in the composer.
      this.takeBack(named);
    } else if (state === 'queued') this.echoes.put({ ...named, state: 'sent', to: 'waiting' });
    else if (state === 'done' && to !== 'unsure') {
      const delivered = to ?? 'sent';
      this.echoes.put({ ...(delivered === 'sent' || delivered === 'steered' ? this.received(named) : named), state: 'sent', to: delivered });
      this.isCertain(nonce, named.key);
    } else if (state === 'done' || !isDelivered(echo)) this.echoes.put({ ...named, state: 'unsure', to: 'unsure' });
    // Delivered as the source said itself, and forgotten there since.
    else this.isCertain(nonce, named.key);
    if (flight) this.finish(nonce, flight, { key: named.key });
    return false;
  }

  private isCertain(nonce: string, key: string | undefined): void {
    this.certain.add(nonce);
    const conv = key === undefined ? undefined : this.parts.conv(key);
    if (conv && !conv.old) this.accepted(conv);
  }

  /** They are somewhere else now. `key`: in this conversation. */
  remove(nonces: readonly string[], key?: string): void {
    const there = nonces.filter(this.echoes.find);
    if (!there.length) return;
    for (const nonce of there) {
      const flight = this.flights.get(nonce);
      this.flights.delete(nonce);
      this.certain.delete(nonce);
      if (!flight) continue;
      clearTimeout(flight.timer);
      this.finish(nonce, flight, { key });
    }
    // The conversation is kept first, or a page that ends right now has the message nowhere.
    if (key !== undefined) this.parts.keep.flush(`conv/${key}`);
    this.echoes.drop(there);
  }
}
