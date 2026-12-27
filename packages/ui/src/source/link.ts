import {
  COMMANDS, Refused, isSay, linkSource, unknownOutcome, type Bytes, type Command, type LinkRef,
  type Params, type Result, type Source, type SourceEvent, type UiHost,
} from '@clawket/inbox';
import {
  createChannel, digest, fromBase64Url, toBase64Url,
  type ChannelEvent, type Claim, type DeviceChannel, type Reply,
} from '@clawket/link';
import { relayHost } from '@clawket/link/invite';

export function keyOf(pub: string) {
  const key = fromBase64Url(pub);
  if (key?.length !== 32) throw new Refused({ say: 'error.notPaired' });
  return key;
}

/** The shell holds the private key. Only the public key and a single handshake's answer cross the bridge. */
export function channelFor(host: UiHost, link: LinkRef, claim?: Claim): DeviceChannel {
  const official = host.linkService?.origin ?? '';
  if (link.id !== linkSource(digest(keyOf(link.pub))) || !relayHost(link.invited) ||
      (link.relay !== link.invited && link.relay !== official) || !relayHost(link.relay)) {
    throw new Refused({ say: 'error.notPaired' });
  }
  return createChannel({
    link, claim, official, app: host.version, lang: host.language, dial: (url) => new WebSocket(url),
    self: {
      pub: keyOf(link.key),
      async dh(pub) {
        const answer = await host.ask({ t: 'link/dh', link: link.id, pub: toBase64Url(pub) });
        return keyOf(answer.secret);
      },
    },
  });
}

export function resultOf<C extends Command>(name: C, reply: Reply): Result<C> {
  if (reply.ok) return reply.json as Result<C>;
  if (reply.code === 'failed' && reply.written) return unknownOutcome(name);
  if (isSay(reply.error)) throw new Refused(reply.error);
  switch (reply.code) {
    case 'unsupported': throw new Refused({ say: 'error.unsupported' });
    case 'too_large': throw new Refused({ say: 'error.tooLarge' });
    case 'forbidden': throw new Refused({ say: 'route.readOnly' });
    case 'failed': case 'offline': throw new Refused({ say: 'error.offline' });
    default: throw new Refused({ say: 'error.other' });
  }
}

/** One channel per computer, independent of list order or the computer changing networks. */
export class LinkSource implements Source {
  readonly kind = 'link';
  readonly id: string;
  private listeners = new Set<(event: SourceEvent) => void>();
  private off?: () => void;
  constructor(
    private readonly host: UiHost,
    private link: LinkRef,
    private readonly channel: DeviceChannel = channelFor(host, link),
  ) { this.id = link.id; }

  matches(other: LinkRef) {
    return this.link.pub === other.pub && this.link.key === other.key &&
      this.link.room === other.room && this.link.invited === other.invited;
  }
  start() {
    if (this.off) return;
    const stop = this.channel.on((input) => this.hear(input));
    const unwatch = this.host.on((m) => {
      if ((m.t === 'net' && m.online) || (m.t === 'active' && m.on)) this.channel.wake();
    });
    this.off = () => { stop(); unwatch(); };
    this.channel.connect();
  }
  stop() {
    this.off?.();
    this.off = undefined;
    this.channel.close();
  }
  front(on: boolean) { this.channel.front(on); }
  view(key?: string) { this.channel.view(key); }
  on(listener: (event: SourceEvent) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  private hear(input: ChannelEvent) {
    let event: SourceEvent;
    if (input.t === 'event') {
      const raw = input.event;
      if (!raw || typeof raw !== 'object' || !('t' in raw) || typeof raw.t !== 'string') return;
      // Only channel state may report liveness. An invitation never grants owner-only events.
      if (['up', 'down', 'note', 'pair', 'paired', 'joined'].includes(raw.t)) return;
      event = raw as SourceEvent;
      if (event.t === 'hello' || event.t === 'host') {
        if (!event.host || !Array.isArray(event.host.agents)) return;
        const reach = this.channel.learn(event.host.reach);
        const name = event.host.name;
        if (reach || (name && name !== this.link.name)) {
          this.link = { ...this.link, ...reach, name: name || this.link.name };
          this.host.send({ t: 'link/save', link: this.link });
        }
      }
    } else if (input.t === 'down') {
      event = { t: 'down', why: input.why === 'stranger' ? 'needs-you' : input.why };
    } else event = input;
    for (const hear of this.listeners) hear(event);
  }
  async ask<C extends Command>(name: C, params: Params<C>): Promise<Result<C>> {
    if (COMMANDS[name].who === 'owner') throw new Refused({ say: 'error.unsupported' });
    return resultOf(name, await this.channel.request(name, params));
  }
  async bytes(ref: string, part?: { at: number; n: number } | 'small'): Promise<Bytes> {
    const reply = await this.channel.request('bytes', { ref, ...(part === 'small' ? { small: true } : part) });
    if (!reply.ok) {
      if (isSay(reply.error) && reply.error.say.startsWith('file.')) throw new Refused(reply.error);
      throw new Refused({ say: reply.code === 'gone' ? 'file.gone' : 'file.other' });
    }
    const { data, size, name, mime } = reply;
    if (!data) throw new Refused({ say: 'file.gone' });
    return { data, size, name, mime };
  }
}
