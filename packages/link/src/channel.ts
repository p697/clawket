import { fromJson, isObject } from './bytes';
import { LinkError } from './errors';

const WIRE_CODES = [
  'unsupported', 'forbidden', 'gone', 'busy', 'limited', 'too_large', 'offline',
  'refused', // the source's own no
  'failed', // outcome unknown
] as const;
export type WireCode = (typeof WIRE_CODES)[number];

export type Reply =
  | { ok: true; json?: unknown; data?: Uint8Array; mime?: string; name?: string; size?: number }
  | { ok: false; written: boolean /* false: it never left */; code: WireCode; error?: unknown };

export type ChannelEvent =
  | { t: 'up'; way: 'near' | 'far' }
  | { t: 'event'; event: unknown }
  | { t: 'down'; why: 'starting' | 'away' | 'net' | 'old-app' | 'old-computer' | 'removed' | 'stranger' };

/** What a page or a shell holds of a linked computer. */
export interface Channel {
  connect(): void;
  close(): void;
  /** Back on screen, or on another network. */
  wake(): void;
  /** Never rejects, never repeats. */
  request(name: string, params: unknown): Promise<Reply>;
  view(key?: string): void;
  front(on: boolean): void;
  on(event: (e: ChannelEvent) => void): () => void;
}

/** The body of an answer that is not `ok`. An unknown code proves nothing, so it reads as `failed`. */
export function readFailure(body: Uint8Array): { code: WireCode; error?: unknown } {
  const failure = fromJson(body);
  if (!isObject(failure)) throw new LinkError('bad_message');
  const code = WIRE_CODES.find((known) => known === failure.code) ?? 'failed';
  return failure.error === undefined ? { code } : { code, error: failure.error };
}
