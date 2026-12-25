import type { Command, Delivered, Params, Result } from './commands';
import type { Say, Text } from './say';
import type { Ask, Conv, Host, Item, Live, Me, Route, Scope, State } from './types';

export type Way = 'here' | 'near' | 'far';
export type DownWhy =
  'starting' | 'away' | 'net' | 'old-app' | 'old-computer' | 'removed' | 'paused' | 'needs-you' | 'unwatched';

/**
 * Keys in events are inner keys. An unknown `t` or field is ignored. After `down`, nothing held from the
 * source is current until the next `hello`, which also follows every gap.
 */
export type SourceEvent =
  | { t: 'up'; way: Way }
  | { t: 'down'; why: DownWhy }
  | { t: 'hello'; host: Host; me: Me; items: Item[]; asOf: number; more?: true }
  | { t: 'host'; host: Host }
  /** A window of the list. `more`: older ones exist, `list` pages them. */
  | { t: 'items'; items: Item[]; asOf: number; more?: true }
  | { t: 'item'; item: Item }
  /** The conversation no longer exists for this receiver. Never sent for one that left the window. */
  | { t: 'gone'; key: string; why: 'removed' | 'scope' }
  | { t: 'conv'; conv: Conv }
  | { t: 'live'; key: string; live?: Live }
  | { t: 'asks'; key: string; asks: Ask[]; route: Route }
  | { t: 'done'; key: string; state: State; line: Text }
  /** Metadata changed: read again if shown. */
  | { t: 'touch'; key: string }
  /** A queued or unsure message settled. */
  | { t: 'sent'; key: string; nonce: string; to: Delivered }
  | { t: 'update'; state: 'checking' | 'running' | 'done' | 'failed'; why?: Say }
  /** From here on for the owner only. */
  | {
      t: 'note';
      id: string;
      key: string;
      title: Text;
      sub?: Text;
      body: Text;
      acts?: { id: string; name: Text }[];
      reply?: Text;
    }
  /** A device asks for more. */
  | { t: 'pair'; id: string; device: string; name: string; scope: Scope }
  /** That request is settled. */
  | { t: 'paired'; id: string }
  /** A new device. */
  | { t: 'joined'; id: string; name: string; via: 'code' | 'upgrade' };

export interface Bytes {
  data: Uint8Array;
  mime?: string;
  name?: string;
  size?: number;
}

/** One inbox the page draws: the engine on this computer, a linked computer, or a 3.x connection. */
export interface Source {
  readonly id: string;
  readonly kind: 'local' | 'link' | 'connection';
  start(): void;
  stop(): void;
  /** On screen and unlocked. */
  front(on: boolean): void;
  /**
   * The conversation on screen. Repeated every 8 s, with a lease of 20 s. `opened`: the user has just opened it,
   * said once for each opening. A 3.x connection may connect for it, and for nothing else the page does.
   */
  view(key?: string, opened?: boolean): void;
  /** Rejects with `Refused`: the command never reached the Agent, unless the code is `error.uncertain`. */
  ask<C extends Command>(name: C, params: Params<C>): Promise<Result<C>>;
  /** Rejects with a `file.*` code. */
  bytes(ref: string, part?: { at: number; n: number } | 'small'): Promise<Bytes>;
  /** Desktop only: an address that streams media. */
  url?(ref: string, small?: boolean): string | undefined;
  on(event: (e: SourceEvent) => void): () => void;
}
