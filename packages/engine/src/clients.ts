import type { Item, SourceEvent } from '@clawket/inbox';
import type { Viewer } from './scope';

/** Without a sign of life from the page this long, nobody looks at the conversation any more. */
const LEASE = 20_000;

/** One window or device that listens. Two windows of one computer are two clients, each with its own view. */
export class Client {
  /** On screen and unlocked. */
  isFront = true;
  host?: string;
  private view?: { key: string; until: number; conv?: string; way?: string };

  constructor(public viewer: Viewer, readonly send: (event: SourceEvent) => void) {}

  look(key: string | undefined, conv?: string): void {
    const until = Date.now() + LEASE;
    if (!key) this.view = undefined;
    else if (this.view?.key === key) this.view.until = until;
    else this.view = { key, until, conv };
  }

  get key(): string | undefined {
    return this.isFront && this.view && this.view.until > Date.now() ? this.view.key : undefined;
  }

  /** True when this is not what the client has already. */
  isNews(key: string, what: 'conv' | 'way', now: string): boolean {
    if (this.view?.key !== key || this.view[what] === now) return false;
    this.view[what] = now;
    return true;
  }

  /** It was answered with this. */
  got(key: string, conv: string): void {
    if (this.view?.key === key) this.view.conv ??= conv;
  }
}

/** What one receiver sees of a row: one that may only look can do nothing with it. */
export const itemFor = ({ owner, write }: Viewer, item: Item): Item => (owner || write ? item : { ...item, may: [] });
