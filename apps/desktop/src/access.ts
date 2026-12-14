import { randomBytes, randomInt } from 'node:crypto';
import type { Grant } from './model';

export const secret = () => randomBytes(32).toString('base64url');
export class Denied extends Error {}
export class Access {
  readonly owner = secret();
  onRevoke?: (id: string) => void;
  private clients = new Map<string, Grant>();

  list(now = Date.now()) {
    for (const [key, g] of this.clients)
      if (g.expires <= now) {
        this.clients.delete(key);
        this.onRevoke?.(g.id);
      }
    return Array.from(this.clients.values());
  }

  request(now = Date.now()) {
    if (this.list(now).length >= 8) throw new Denied();
    const token = secret();
    let code: string;
    do {
      code = String(randomInt(100000, 1000000));
    } while (this.list(now).some((g) => g.code === code));
    const grant = { id: secret(), code, expires: now + 90_000 };
    this.clients.set(token, grant);
    return { token, ...grant };
  }

  get(token: string, now = Date.now()) {
    const grant = this.clients.get(token);
    if (!grant || grant.expires <= now) throw new Denied();
    return grant;
  }

  allow(id: string, thread: string, write: boolean, now = Date.now(), additional: string[] = []) {
    const grant = this.list(now).find((g) => g.id === id && !g.thread && !g.computer);
    if (!grant || !thread || additional.length > 11) throw new Denied();
    Object.assign(grant, { thread, additional: [...additional], write, expires: now + 30 * 60_000 });
  }

  computer(write: boolean) {
    const grant = this.request();
    Object.assign(this.get(grant.token), { computer: true, write, expires: Date.now() + 30 * 60_000 });
    return grant;
  }

  revoke(id: string) {
    for (const [key, g] of this.clients)
      if (g.id === id) {
        this.clients.delete(key);
        this.onRevoke?.(g.id);
      }
  }

  verify(token: string, thread?: string, send = false) {
    if (token === this.owner) return;
    const g = this.get(token);
    if (
      !thread ||
      (!g.computer && g.thread !== thread && !g.additional?.includes(thread)) ||
      (send && !g.write)
    )
      throw new Denied();
  }
}
