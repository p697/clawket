import { isMessage, kindOf, newsId, Refused, speaker, Watch, type Item, type News } from '@clawket/inbox';
import { noticeWords } from '@clawket/inbox/notice-words';
import { fromBase64Url, seal, toBase64Url, unseal, type Answer } from '@clawket/link';
import { receiverOf, type DeviceRecord, type Devices } from './devices';
import type { Hub } from './gate';
import { letter, parcel, registration, reply, type Detail, type Parcel, type Registration } from './letter';
import { may, type Receiver } from './permissions';
import type { Room } from './room';
import { isJson, type Json } from './store/files';

type Phone = DeviceRecord & { push: Registration };
type Posting = { packet: Parcel; keys: string[]; until: number; next: number; retries: number };
/** `again`: it was told before, and may have been lost on the way. */
type Pending = { news: News; since: number; again?: true };
type Ready = News & Pick<Pending, 'again'>;
type Action = { id: string; ok: boolean; how: 'done' | 'gone' | 'no' | 'unsure'; why?: string };

const DAY = 86_400_000;
const DRIFT = 300_000;
/** How long something may wait until nobody sits at the computer any more. Finished work is soon of no interest. */
const HOLDS = { need: 3 * DAY, message: DAY, done: 600_000 };
/** The finished work of all coding Agents is one notification that counts up. */
const WORK = 'work|done';
const no = (say: string) => new Refused({ say });
const unsupported = () => no('error.unsupported');
const registered = (d: DeviceRecord): d is Phone => d.push?.on === true;
const phone = (d?: DeviceRecord) => d?.kind === 'phone' || d?.kind === 'tablet';

class Bell {
  readonly watch = new Watch();
  readonly waiting = new Map<string, Pending>();
  readonly retry = new Set<Posting>();
  /** What waits for the user and was told, by conversation, until the phone has been in front. */
  readonly told = new Map<string, string>();
  shown = new Set<string>();
  rang = -Infinity;
}

export interface PushOptions {
  devices: Devices;
  hub: Hub;
  room(): Pick<Room, 'isOk' | 'notify' | 'supports' | 'register'> | undefined;
  request(id: string, name: 'answer' | 'send', params: Json): Promise<Answer>;
  changed(): void;
}

/** One registration and one view of the inbox per device. No notice can start a way to the computer. */
export class Push {
  private readonly bells = new Map<string, Bell>();
  // Visit refreshes FRONT_MS for every ping and reports only transitions.
  private readonly front = new Set<string>();
  private readonly acted = new Map<string, Promise<Action>>();
  private desk = { until: 0, looking: '' };
  private stopped = false;

  constructor(private readonly options: PushOptions) {}

  close(): void {
    this.stopped = true;
    this.bells.clear();
    this.front.clear();
  }

  can(who: Receiver): boolean {
    const device = this.options.devices.byId(who.id);
    const push = device?.push?.on ? device.push : undefined;
    return phone(device) && this.options.room()?.supports(push?.platform, push?.env) === true;
  }

  kids(): string[] {
    const now = Date.now();
    const phones = this.options.devices.all.filter(registered);
    return [...phones.map(d => d.push.kid), ...phones.flatMap(d => (d.previous ?? []).filter(p => now < p.until).map(p => p.kid))].slice(0, 256);
  }

  reset(id: string): void {
    this.bells.delete(id);
    this.options.room()?.register();
  }

  async set(who: Receiver, params: Json): Promise<object> {
    const { devices } = this.options;
    const device = devices.byId(who.id);
    if (!device || !phone(device)) throw unsupported();
    if (params.on === false) return this.forget(device.id);
    const reg = registration(params);
    if (!reg) throw unsupported();
    const room = this.options.room();
    if (!room?.isOk) throw no('notify.tryAway');
    if (!room.supports(reg.platform, reg.env)) throw no('notify.tryNoService');
    const now = Date.now();
    const old = device.push?.on ? device.push : undefined;
    if (old?.kid === reg.kid && old.key !== reg.key) throw unsupported();
    if (old?.kid !== reg.kid && this.kids().includes(reg.kid)) throw unsupported();
    const previous = (device.previous ?? []).filter(p => p.until > now);
    if (old && old.kid !== reg.kid) previous.unshift({ kid: old.kid, key: old.key, until: now + DAY });
    // One token on this computer gets one alert even after another pairing.
    for (const other of devices.all.filter(registered)) {
      if (other.id !== device.id && other.push.token === reg.token && other.push.platform === reg.platform) this.forget(other.id);
    }
    try { devices.change(device.id, { push: reg, previous: previous.slice(0, 48) }); }
    finally {
      // A phone registers anew each time it connects. What it was told and what still waits for it stays.
      if (old) this.bells.get(device.id)?.retry.clear();
      else this.bells.delete(device.id);
      room.register();
      this.options.changed();
    }
    return {};
  }

  private forget(id: string): object {
    try { this.options.devices.change(id, { push: undefined, previous: undefined }); }
    finally { this.reset(id); this.options.changed(); }
    return {};
  }

  /** Each reason for a phone that stays silent has its own words, because each asks for something else. */
  async test(who: Receiver): Promise<object> {
    const device = this.options.devices.byId(who.id);
    if (!device || !phone(device)) throw unsupported();
    const reg = device.push?.on ? device.push : undefined;
    const room = this.options.room();
    if (!room?.isOk) throw no('notify.tryAway');
    if (!room.supports(reg?.platform, reg?.env)) throw no('notify.tryNoService');
    if (!registered(device)) throw no('notify.tryOff');
    const { push } = device;
    const word = noticeWords(push.lang);
    const p = parcel(push, {
      v: 1, at: Date.now(), ks: [], t: word({ say: 'notify.testTitle' }), b: word({ say: 'notify.testBody' }), test: true,
    }, 'test', { loud: true, sound: true, keep: 600 });
    const result = p && await room.notify(p);
    if (result?.to === 'gone' && this.current(device)) this.forget(device.id);
    if (result?.to === 'sent') return {};
    throw no(result?.to === 'gone' ? 'notify.tryGone' : result?.to === 'refused' ? 'notify.tryRefused' : 'notify.tryLater');
  }

  async presence({ idle, locked, looking }: Json): Promise<object> {
    if (typeof idle !== 'number' || idle < 0 || typeof locked !== 'boolean') throw unsupported();
    this.desk = { until: locked || idle >= 120 ? 0 : Date.now() + 40_000, looking: typeof looking === 'string' ? looking : '' };
    return {};
  }

  active(id: string, on: boolean): void {
    if (on) this.front.add(id);
    else if (this.front.delete(id)) this.remind(id);
  }

  /**
   * The phone was in front and is not any more. While it had no network Apple kept only the last notification for it,
   * so what still waits unseen is told once more, without a sound: it takes the place of the first one.
   */
  private remind(id: string): void {
    const device = this.options.devices.byId(id);
    const bell = this.bells.get(id);
    const source = device && bell && this.options.hub.alerts?.(receiverOf(device, this.options.hub));
    if (!source) return;
    const now = Date.now();
    for (const item of source.items) {
      if (bell.told.get(item.key) !== newsId(item) || !item.unread || bell.waiting.has(item.key)) continue;
      bell.waiting.set(item.key, { news: { item, kind: 'need', id: newsId(item) }, since: now, again: true });
    }
    bell.told.clear();
  }

  tick(): void {
    if (this.stopped || this.options.hub.isClosing) return;
    const now = Date.now();
    for (const device of this.options.devices.all.filter(registered)) this.feed(device, now);
  }

  private visible(d: Phone, item: Item): boolean {
    const target = this.options.hub.conversation(item.key);
    return !!target && target.agent === item.agent && (!d.push.agents || d.push.agents.includes(item.agent)) && may(receiverOf(d, this.options.hub), 'item', target);
  }

  private detail(d: Phone, item: Item): Detail {
    const found = this.options.hub.detail?.(item.key);
    const ask = found?.ask?.id === item.ask ? found?.ask : undefined;
    const canReply = (ask ? true : !item.ask && !!found?.canReply) &&
      may(receiverOf(d, this.options.hub), ask ? 'answer' : 'send', this.options.hub.conversation(item.key));
    return { ask, canReply };
  }

  private feed(device: Phone, now: number): void {
    const { id, push: reg } = device;
    const source = this.options.hub.alerts?.(receiverOf(device, this.options.hub));
    if (!source) return;
    const items = source.items.filter(item => this.visible(device, item));
    const visible = new Map(items.map(item => [item.key, item]));
    const bell = this.bells.get(id) ?? new Bell();
    this.bells.set(id, bell);
    for (const news of bell.watch.feed(items, now, source.fresh, source.run)) {
      const { item: { ask, key }, kind } = news;
      // As in a conversation of a channel: that has rung by itself, unless the Agent cannot go on.
      if (!ask && source.elsewhere?.(key)) continue;
      bell.waiting.set(key, { news, since: now });
      if (kind === 'need') bell.told.set(key, news.id);
      else bell.told.delete(key);
    }
    const groups = new Map<string, Ready[]>();
    const desk = now < this.desk.until;
    const ready = !desk && !this.front.has(id) && this.options.room()?.supports(reg.platform, reg.env);
    for (const [key, { again, news, since }] of bell.waiting) {
      const item = visible.get(key);
      const age = now - since;
      if (!item || !reg[news.kind] || news.kind !== kindOf(item) || item.ask !== news.item.ask ||
        age > HOLDS[news.kind === 'done' && isMessage(item) ? 'message' : news.kind] ||
        (age >= 3000 && (this.front.has(id) || (desk && this.desk.looking === key)))) {
        bell.waiting.delete(key);
      } else if (ready && age >= 3000) {
        const { agent, place } = item;
        const group = speaker(item) === undefined ? 'work|' + news.kind : JSON.stringify([agent, place.kind === 'person' && place.id, news.kind]);
        groups.set(group, [...(groups.get(group) ?? []), { ...news, item, again }]);
        bell.waiting.delete(key);
      }
    }
    const keep = [...bell.shown].filter(key => {
      const item = visible.get(key);
      return item && kindOf(item);
    });
    if (!ready) {
      if (this.front.has(id)) bell.shown = new Set(keep);
      return;
    }
    for (const retry of bell.retry) {
      if (retry.next > now) continue;
      bell.retry.delete(retry);
      if (retry.until > now && retry.keys.every(key => {
        const item = visible.get(key);
        return !!item && !!kindOf(item);
      })) void this.deliver(device, bell, retry);
    }
    const badge = reg.need ? items.filter(item => item.mine).length : 0;
    if (keep.length < bell.shown.size) {
      const msg = parcel(reg, { v: 1, at: now, keep }, 'tidy', { loud: false, sound: false, badge, keep: DAY / 1000 });
      if (msg) this.post(device, bell, msg, [], now);
      bell.shown = new Set(keep);
    }
    for (const [group, news] of groups) {
      if (group === WORK) news.push(...this.finished(bell, visible, news));
      for (const batch of group === WORK || news.length > 3 ? [news] : news.map(n => [n])) {
        const [{ again, item, kind }] = batch;
        const isOne = batch.length === 1;
        const detail = isOne ? this.detail(device, item) : { canReply: false };
        const loud = kind === 'need' || (isOne && isMessage(item));
        const sound = loud && !again && now - bell.rang >= 60_000;
        const days = kind === 'need' ? 7 : loud ? 3 : 1;
        const msg = parcel(reg, letter(reg, batch, detail, now), isOne && group !== WORK ? item.key : group,
          { loud, sound, badge, keep: days * DAY / 1000 });
        if (!msg) continue;
        if (sound) bell.rang = now;
        this.post(device, bell, msg, batch.map(n => n.item.key), now);
      }
    }
  }

  /** Finished work that the notification on the phone already counts. */
  private finished(bell: Bell, visible: Map<string, Item>, news: News[]): Ready[] {
    return [...bell.shown].flatMap(key => {
      const item = visible.get(key);
      return item && speaker(item) === undefined && kindOf(item) === 'done' && news.every(n => n.item.key !== key)
        ? [{ item, kind: 'done' as const, id: newsId(item) }] : [];
    });
  }

  private post(device: Phone, bell: Bell, packet: Parcel, keys: string[], now: number): void {
    void this.deliver(device, bell, { packet, keys, until: now + packet.keep * 1000, next: now, retries: 0 });
  }

  private current(device: Phone): boolean {
    return !this.stopped && this.options.devices.byId(device.id)?.push === device.push;
  }

  private async deliver(device: Phone, bell: Bell, post: Posting): Promise<void> {
    const { packet, keys, retries, until } = post;
    const result = await this.options.room()?.notify(packet).catch(() => undefined);
    if (!this.current(device) || this.bells.get(device.id) !== bell) return;
    if (result?.to === 'gone') {
      try { this.forget(device.id); } catch { /* A failed disk write is recorded by Devices. */ }
    } else if (result?.to === 'sent') {
      bell.shown = new Set([...bell.shown, ...keys].slice(-30));
    } else if (result?.to !== 'refused' && retries < 3) {
      const next = Date.now() + (result?.after ?? 5 * 2 ** retries) * 1000;
      if (next < until) bell.retry.add({ ...post, next, retries: retries + 1 });
    }
  }

  async act(body: string): Promise<string | undefined> {
    if (this.stopped) return;
    const bytes = fromBase64Url(body);
    if (!bytes || bytes.length < 36 || bytes.length > 16_384) return;
    const kid = toBase64Url(bytes.subarray(0, 8));
    for (const d of this.options.devices.all.filter(registered)) {
      const known = d.push.kid === kid ? d.push : d.previous?.find(key => key.kid === kid && key.until > Date.now());
      if (!known) continue;
      const key = { kid, key: fromBase64Url(known.key)! };
      try {
        const act = unseal(key, 'up', bytes.subarray(8));
        if (!isJson(act) || typeof act.id !== 'string' || !/^[\w-]{16,64}$/.test(act.id)) return;
        const name = d.id + '|' + act.id;
        const answer = this.acted.get(name) ?? this.answer(d, act, act.id);
        this.acted.set(name, answer);
        if (this.acted.size > 256) this.acted.delete(this.acted.keys().next().value!);
        return toBase64Url(seal(key, 'back', await answer));
      } catch { return; }
    }
  }

  private async answer(device: Phone, act: Json, id: string): Promise<Action> {
    const word = noticeWords(device.push.lang);
    const not = (how: 'gone' | 'no' | 'unsure' = 'no', say = 'notify.notSent'): Action => ({ id, ok: false, how, why: word({ say }) });
    const { k, n, at, text } = act;
    if (act.v !== 1 || typeof k !== 'string' || typeof n !== 'string' || typeof act.do !== 'string' || typeof at !== 'number') return not();
    if (Math.abs(Date.now() - at) > DRIFT) return not('gone', 'notify.tooLate');
    const source = this.options.hub.alerts?.(receiverOf(device, this.options.hub));
    const item = source?.items.find(i => i.key === k);
    const kind = item && kindOf(item);
    if (!item || !kind || !device.push[kind] || !device.push.body || !this.visible(device, item) ||
      newsId(item) !== n) return not('gone', 'notify.alreadyHandled');
    const detail = this.detail(device, item);
    const offered = letter(device.push, [{ item, kind, id: n }], detail, Date.now());
    const words = typeof text === 'string' && text.length <= 4000 ? text.trim() : '';
    if (act.do === 'say' ? !words || !offered.say : !offered.acts?.some(a => a.id === act.do)) return not();
    // Both commands keep the action id as their durable device-scoped nonce. A restart cannot double-send.
    const answer = detail.ask && reply(detail.ask, act.do, words);
    if (detail.ask && !answer) return not();
    const result = answer
      ? await this.options.request(device.id, 'answer', { nonce: id, key: k, id: n, ...answer.params })
      : await this.options.request(device.id, 'send', { nonce: id, key: k, text: words });
    if (!result.ok) return not(result.code === 'failed' ? 'unsure' : result.code === 'gone' ? 'gone' : 'no');
    if (isJson(result.json) && result.json.to === 'unsure') return not('unsure');
    return { id, ok: true, how: 'done' };
  }
}
