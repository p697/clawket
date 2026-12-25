import { DurableObject } from 'cloudflare:workers';
import { oneMore, type Rule, type Span } from './budget';
import { DAY_MS } from './limits';
import { randomText, sha256, toBase64Url, utf8 } from './text';

interface Salt {
  salt: string;
  until: number;
}

/** Counts what one address does, in one place for the whole world and through every restart. */
export class Limiter extends DurableObject {
  /** Whether one more is allowed. A refused one costs no write. */
  async take(rule: Rule): Promise<boolean> {
    const span = oneMore(this.ctx.storage.kv.get<Span>('span'), rule, Date.now());
    if (!span) return false;
    this.ctx.storage.kv.put('span', span);
    await this.ctx.storage.setAlarm(span.until);
    return true;
  }

  /** The salt of this day. It is random and then deleted, and with it goes every way back to an address. */
  async salt(): Promise<Salt> {
    const now = Date.now();
    const kept = this.ctx.storage.kv.get<Salt>('salt');
    if (kept && now < kept.until) return kept;
    const fresh = { salt: randomText(32), until: (Math.floor(now / DAY_MS) + 1) * DAY_MS };
    this.ctx.storage.kv.put('salt', fresh);
    await this.ctx.storage.setAlarm(fresh.until);
    return fresh;
  }

  override async alarm(): Promise<void> {
    // A use at the last moment may have begun a new span before this ran.
    const held = this.ctx.storage.kv.get<Span>('span') ?? this.ctx.storage.kv.get<Salt>('salt');
    if (held && held.until > Date.now()) await this.ctx.storage.setAlarm(held.until);
    else await this.ctx.storage.deleteAll();
  }
}

let today: Salt | undefined;

/** The name under which an address is counted. */
export const addressKey = (limits: DurableObjectNamespace<Limiter>, address: string): Promise<string> =>
  saltedKey(limits, networkOf(address));

/** The name under which an address or a phone's token is counted. The text itself is neither stored nor logged. */
export async function saltedKey(limits: DurableObjectNamespace<Limiter>, text: string): Promise<string> {
  if (!today || Date.now() >= today.until) {
    const { salt, until } = await limits.getByName('salt').salt();
    today = { salt, until };
  }
  return toBase64Url(await sha256(utf8(`${today.salt}|${text}`)));
}

/** An IPv4 address, or the /64 of an IPv6 one: a single connection has all the addresses inside it. */
export function networkOf(address: string): string {
  if (!address.includes(':') || address.includes('.')) return address.slice(address.lastIndexOf(':') + 1);
  const [front = '', back] = address.split('::');
  const groups = front.split(':').filter(Boolean);
  if (back !== undefined) {
    const last = back.split(':').filter(Boolean);
    groups.push(...Array<string>(Math.max(0, 8 - groups.length - last.length)).fill('0'), ...last);
  }
  return groups.slice(0, 4).map((group) => parseInt(group, 16).toString(16)).join(':');
}
