import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

export type Head = Pick<IncomingMessage, 'method' | 'headers'>;

const digest = (text: string): Buffer => createHash('sha256').update(text).digest();

/** Compared in the same time whatever is wrong with it, and whatever its length. */
export const isToken = (given: unknown, token: string): boolean => timingSafeEqual(digest(typeof given === 'string' ? given : ''), digest(token));

/**
 * The status a request is turned away with, from its head alone, or nothing. Everything that a web page can do is
 * caught before the token is looked at: a page always names its origin, and one whose own name was made to lead to this
 * computer still says that name in `Host`. Nobody without the token learns whether a path exists.
 */
export function turnedAway({ headers, method }: Head, { port, token }: { port: number; token: string }): number | undefined {
  if (headers.host !== `127.0.0.1:${port}`) return 421;
  if (headers.origin !== undefined) return 403;
  if (method !== 'GET' && method !== 'POST') return 405;
  if (!isToken(headers['x-clawket'], token)) return 401;
  // A form of a page can only send other kinds.
  if (method === 'POST' && !/^application\/json\s*(?:;|$)/i.test(headers['content-type'] ?? '')) return 415;
  return undefined;
}
