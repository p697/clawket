import { fromJson, isObject, join, toJson, view } from './bytes';
import { LinkError } from './errors';
import { HEAD_BYTES } from './limits';

/** The local network, or the room. */
export type Way = 'near' | 'far';

/** What a device shows to be let in: the code of an invitation, and how the computer lists the device. */
export interface Claim {
  code: string;
  name: string;
  kind: string;
}

/** The first byte of every binary frame. */
export const FRAME = { hello: 1, answer: 2, data: 3 } as const;

/**
 * What stands at the head of a message inside the encryption. `z` marks a body packed with gzip.
 * A request asks for something, an answer carries the number of its request, `ok` or not, and
 * everything else is an event. Which names exist is not known here.
 */
export type Head =
  | { q: number; c: string; z?: 1 }
  | { a: number; ok: 1; z?: 1; m?: string; n?: string; s?: number }
  | { a: number; ok: 0 }
  | { t: string; z?: 1 };

export interface Message {
  head: Head;
  body: Uint8Array;
}

/** `u32be head length | JSON head | body`. */
export function packMessage(head: Head, body: Uint8Array): Uint8Array {
  const json = toJson(head);
  if (json.length > HEAD_BYTES) throw new LinkError('too_large');
  const length = new Uint8Array(4);
  view(length).setUint32(0, json.length);
  return join([length, json, body]);
}

export function readMessage(message: Uint8Array): Message {
  if (message.length < 4) throw new LinkError('bad_message');
  const length = view(message).getUint32(0);
  if (length > HEAD_BYTES || length > message.length - 4) throw new LinkError('bad_message');
  return { head: readHead(fromJson(message.subarray(4, 4 + length))), body: message.subarray(4 + length) };
}

/** The body of an event or of what an event says. An empty one has no fields. */
export function readFields(body: Uint8Array): Record<string, unknown> {
  const fields = body.length === 0 ? {} : fromJson(body);
  if (!isObject(fields)) throw new LinkError('bad_message');
  return fields;
}

const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const isName = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 64;

/** Copies the known fields, so nothing unknown travels on under a known type. */
function readHead(value: unknown): Head {
  if (!isObject(value)) throw new LinkError('bad_message');
  const packed = value.z === 1 ? { z: 1 as const } : {};
  if (isCount(value.q) && isName(value.c)) return { q: value.q, c: value.c, ...packed };
  if (isCount(value.a) && value.ok === 0) return { a: value.a, ok: 0 };
  if (isCount(value.a) && value.ok === 1) {
    return {
      a: value.a,
      ok: 1,
      ...packed,
      ...(typeof value.m === 'string' ? { m: value.m } : {}),
      ...(typeof value.n === 'string' ? { n: value.n } : {}),
      ...(isCount(value.s) ? { s: value.s } : {}),
    };
  }
  if (isName(value.t)) return { t: value.t, ...packed };
  throw new LinkError('bad_message');
}

/**
 * What the room or the other side says outside the encryption. Anyone on the way can forge it, so
 * it may start an attempt, and never changes what is stored or which version is good enough.
 */
export type Hint = { t: 'here' } | { t: 'away' } | { t: 'again' } | { t: 'version'; min: number; max: number };

export function readHint(text: string): Hint | undefined {
  if (text.length > 256) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isObject(value)) return undefined;
  if (value.t === 'here' || value.t === 'away' || value.t === 'again') return { t: value.t };
  if (value.t === 'version' && isCount(value.min) && isCount(value.max) && value.min <= value.max) {
    return { t: 'version', min: value.min, max: value.max };
  }
  return undefined;
}
