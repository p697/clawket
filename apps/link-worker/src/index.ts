import type { Env } from './env';
import { addressKey, networkOf } from './limiter';
import { ACTS_PER_ADDRESS, ACT_BYTES } from './limits';
import { roomObject } from './names';
import { count } from './observe';
import { deliverable } from './push';
import { sha256, toBase64Url, utf8, type Bytes } from './text';

export { Limiter } from './limiter';
export { Room } from './room';
export { Signer } from './signer';

const ROUTE = /^\/v1\/(computer|device|act)\/([\w-]{22})$/;
const NO_STORE = { 'cache-control': 'no-store' };
const empty = (status: number): Response => new Response(null, { status, headers: NO_STORE });

export default {
  async fetch(request, env): Promise<Response> {
    try {
      return await answer(request, env);
    } catch {
      // What was thrown can name a room or an address, so it is counted and not passed on.
      count(env.COUNTS, 'failed');
      return empty(503);
    }
  },
} satisfies ExportedHandler<Env>;

async function answer(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const get = request.method === 'GET';
  if (get && url.pathname === '/v1/health') return Response.json({ ok: true, v: 1, push: deliverable(env) }, { headers: NO_STORE });
  const [, side, room] = ROUTE.exec(url.pathname) ?? [];
  if (!side || !room) return empty(404);
  if (side === 'act') return request.method === 'POST' ? act(request, env, room) : empty(404);
  if (!get || request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return empty(404);
  if (!(await mayUpgrade(request, env, room))) {
    count(env.COUNTS, 'upgrade.limited');
    return empty(429);
  }
  // A new request: what the caller sent beside it never reaches the room.
  return (await roomObject(env.ROOMS, room)).fetch(`https://room/${side}`, {
    headers: {
      upgrade: 'websocket',
      // Cloudflare chose this Worker by its host, so a caller cannot choose another one.
      ...(side === 'computer' ? { 'x-room': room, 'x-host': url.host, 'x-address': addressOf(request) } : {}),
    },
  });
}

/** A lock-screen action. The phone sends it in the background, where it has no socket. */
async function act(request: Request, env: Env, room: string): Promise<Response> {
  const caller = env.LIMITS.getByName(`act|${await addressKey(env.LIMITS, addressOf(request))}`);
  if (!(await caller.take(ACTS_PER_ADDRESS))) {
    count(env.COUNTS, 'act.limited');
    return empty(429);
  }
  const body = await readUpTo(request, ACT_BYTES.max);
  if (!body || body.length < ACT_BYTES.min) {
    count(env.COUNTS, 'act.bad');
    return empty(body ? 400 : 413);
  }
  const { status, answer: sealed } = await (await roomObject(env.ROOMS, room)).act(body);
  if (!sealed) return empty(status);
  return new Response(sealed, { status, headers: { ...NO_STORE, 'content-type': 'application/octet-stream' } });
}

/**
 * Whether this address may have one more socket of this room. A client can ignore that the room
 * closed it, and only a restart of the room ends such a socket, so they must not pile up quickly.
 * Unlike `Limiter` this counts for one Cloudflare location and needs no other object, so a known
 * computer still depends on nothing but its room.
 */
async function mayUpgrade(request: Request, env: Env, room: string): Promise<boolean> {
  const key = toBase64Url(await sha256(utf8(`${networkOf(addressOf(request))}|${room}`)));
  return (await env.UPGRADES.limit({ key })).success;
}

const addressOf = (request: Request): string => request.headers.get('cf-connecting-ip') ?? '';

/** The body, or nothing when it is longer. The declared length may be missing or wrong. */
async function readUpTo(request: Request, max: number): Promise<Bytes | undefined> {
  const whole = new Uint8Array(max);
  let size = 0;
  if (!request.body) return whole.slice(0, 0);
  for await (const part of request.body as unknown as AsyncIterable<Uint8Array>) {
    if (size + part.length > max) return undefined;
    whole.set(part, size);
    size += part.length;
  }
  return whole.slice(0, size);
}
