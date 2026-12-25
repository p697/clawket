import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { Refused, type Scope, type SourceEvent } from '@clawket/inbox';

/** What an invitation gives to the device that shows its code. */
export interface Rights {
  write: boolean;
  scope: Scope;
}

const LASTS = 5 * 60_000;
/** A device that was told no is not heard again for as long. */
const REST = 10 * 60_000;

const hash = (code: string): Buffer => createHash('sha256').update(code).digest();

/** The one invitation there is. A new one takes its place, and only the hash of the code is kept. */
export class Invitation {
  private open: { hash: Buffer; until: number; ends: number; rights: Rights } | undefined;

  offer(rights: Rights): { code: string; until: number } {
    const code = randomBytes(16).toString('base64url');
    const until = Date.now() + LASTS;
    this.open = { hash: hash(code), until, ends: performance.now() + LASTS, rights };
    return { code, until };
  }

  /**
   * Gives the rights to `admit` when the code is good. It is used up once that has succeeded, all in one step, so
   * of two devices that show it at the same moment only one gets in.
   */
  claim<T>(code: string, admit: (rights: Rights) => T): T | undefined {
    const { open } = this;
    if (!open) return undefined;
    // One of the two clocks can be set back, the other stands still while the computer sleeps.
    if (Date.now() >= open.until || performance.now() >= open.ends) return this.cancel();
    if (!timingSafeEqual(hash(code), open.hash)) return undefined;
    const admitted = admit(open.rights);
    this.cancel();
    return admitted;
  }

  cancel(): undefined {
    this.open = undefined;
  }
}

type Told = Extract<SourceEvent, { t: 'pair' } | { t: 'paired' }>;

/** Devices that ask the owner for the rest of the computer. Each has one request at most, named like the device. */
export class Requests {
  private readonly open = new Map<string, Extract<Told, { t: 'pair' }>>();
  private readonly refused = new Map<string, number>();

  constructor(private readonly tell: (event: Told) => void) {}

  /** For an owner who comes later. */
  get waiting(): readonly SourceEvent[] {
    return [...this.open.values()];
  }

  ask({ id, name }: { id: string; name: string }): void {
    if (this.open.has(id)) return;
    if (performance.now() < (this.refused.get(id) ?? 0)) throw new Refused({ say: 'error.tooFast' });
    const request = { t: 'pair', id, device: id, name, scope: 'all' } as const;
    this.open.set(id, request);
    this.tell(request);
  }

  /** What the device may have from now on, or nothing when the owner said no. */
  settle(id: string, yes: boolean): Scope | undefined {
    const request = this.open.get(id);
    if (!request) throw new Refused({ say: 'error.pairExpired' });
    if (!yes) this.refused.set(id, performance.now() + REST);
    this.drop(id);
    return yes ? request.scope : undefined;
  }

  /** The device is gone, or has got it in another way. */
  drop(id: string): void {
    if (this.open.delete(id)) this.tell({ t: 'paired', id });
  }
}
