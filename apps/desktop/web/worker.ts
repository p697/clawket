import { DurableObject } from 'cloudflare:workers';
import { acceptsSocket, entryFor } from './entry';

const paths = new Set([
  '/',
  '/ui.js',
  '/ui.css',
  '/cat.svg',
  '/breeze.jpg',
  '/breeze-dusk.jpg',
  '/codex.png',
  '/claude-code.png',
  '/deepseek-harness.png',
  '/openclaw.png',
  '/pi.png',
  '/hermes.png',
]);
const wire = /^\/wire\/1\/(computer|visit|enroll|phone)\/(desk|guest)\/([a-f0-9]{64})$/;
const noStore = {
  'Cache-Control': 'private, no-store, max-age=0',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
};
const deny = (status = 403) =>
  Response.json({ error: status === 429 ? 'busy' : 'unavailable' }, { status, headers: noStore });

async function handle(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const entry = entryFor(url, env.PREVIEW_ORIGIN);
  if (!entry) return deny();
  const local = url.protocol === 'http:';
  if (!['GET', 'HEAD'].includes(request.method)) return deny(405);
  const match = wire.exec(url.pathname);
  if (match) {
    const origin = request.headers.get('Origin');
    const browser = (match[1] === 'visit' || match[1] === 'computer') && match[2] === 'guest';
    if (
      url.search ||
      request.method !== 'GET' ||
      request.headers.get('Upgrade')?.toLowerCase() !== 'websocket' ||
      !acceptsSocket(entry, browser, origin, url.origin)
    )
      return deny();
    const source = request.headers.get('CF-Connecting-IP');
    if (!local && !source) return deny();
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(source ?? 'local'));
    const { success } = await env.OPEN_LIMIT.limit({ key: new Uint8Array(digest).join('.') });
    if (!success) return deny(429);
    const room = env.ROOMS.getByName(match[1] + ':' + match[3]);
    // Forward only the role and lane. No cookies, IP, request URL or other
    // metadata from the outside world is needed by the room.
    return room.fetch('https://room.invalid/' + match[1] + '/' + match[2], {
      headers: { Upgrade: 'websocket' },
    });
  }
  if (request.headers.has('Upgrade')) return deny(404);
  if (url.pathname === '/health')
    return Response.json({ service: 'clawket-browser', protocol: 1 }, { headers: noStore });
  // The device address never serves an HTML document or an application asset.
  if (entry === 'device') return deny(404);
  if (url.pathname === '/robots.txt')
    return new Response('User-agent: *\nDisallow: /\n', {
      headers: { ...noStore, 'Content-Type': 'text/plain; charset=utf-8' },
    });
  if (!paths.has(url.pathname)) return deny(404);
  const asset = url.pathname === '/' ? '/index.html' : url.pathname;
  const result = await env.ASSETS.fetch(new URL(asset, url.origin), { method: request.method });
  if (!result.ok) return deny(404);
  const headers = new Headers(noStore);
  headers.set('Content-Type', result.headers.get('Content-Type') ?? 'application/octet-stream');
  headers.set(
    'Content-Security-Policy',
    [
      "default-src 'none'",
      "connect-src 'self' " + (local ? 'ws://' : 'wss://') + url.host,
      "script-src 'self'",
      "img-src 'self' data:",
      "style-src 'self'",
      "frame-ancestors 'none'",
      "base-uri 'none'",
      "form-action 'none'",
      "object-src 'none'",
    ].join('; '),
  );
  if (!local) headers.set('Strict-Transport-Security', 'max-age=31536000');
  return new Response(result.body, { headers });
}

export default {
  async fetch(request, env) {
    try {
      return await handle(request, env);
    } catch {
      console.error(JSON.stringify({ event: 'browser_entry_failed' }));
      return deny(503);
    }
  },
} satisfies ExportedHandler<Env>;

type Member = {
  side: 'desk' | 'guest';
  lane: 'computer' | 'visit' | 'phone' | 'enroll';
  pair: string;
  joined: boolean;
  deadline: number;
  bucket: number;
  frames: number;
  bytes: number;
};

// One rendezvous per random address. No transcript, pairing secret, user
// directory or offline message queue. The only stored values are socket
// metadata for hibernation and a single alarm. Pair loss cannot retry a send.
export class BrowserRoom extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  private active() {
    return this.ctx.getWebSockets().filter((s) => s.readyState === WebSocket.OPEN);
  }

  private closePair(socket: WebSocket, code = 4000) {
    const data: Member | null = socket.deserializeAttachment();
    if (!data) return;
    for (const s of this.active()) {
      const other: Member | null = s.deserializeAttachment();
      if (other?.pair === data.pair) s.close(code, 'closed');
    }
  }

  async fetch(request: Request): Promise<Response> {
    const match = /^\/(computer|visit|phone|enroll)\/(desk|guest)$/.exec(new URL(request.url).pathname);
    if (!match || request.headers.get('Upgrade') !== 'websocket') return deny();
    const lane = match[1] as Member['lane'];
    const side = match[2] as Member['side'];
    const now = Date.now();
    const sockets = this.active();
    if (sockets.length > 1) return deny(409);
    const peer = sockets[0];
    const old: Member | undefined = peer?.deserializeAttachment();
    if (peer && (!old || old.joined || old.lane !== lane || old.side === side || old.deadline <= now))
      return deny(409);
    // Guests only wait for a desktop on the login screen. The other lanes
    // require the owner to already be listening.
    if (!peer && (lane === 'visit') !== (side === 'guest')) return deny(409);
    const pair = old?.pair ?? crypto.randomUUID();
    const deadline =
      now + (peer ? (lane === 'visit' || lane === 'computer' ? 1_800_000 : 300_000) : lane === 'phone' || lane === 'computer' ? 43_200_000 : 90_000);
    const { 0: client, 1: socket } = new WebSocketPair();
    const meta: Member = { side, lane, pair, joined: !!peer, deadline, bucket: now, frames: 0, bytes: 0 };
    this.ctx.acceptWebSocket(socket, [side]);
    socket.serializeAttachment(meta);
    if (peer && old) {
      peer.serializeAttachment({ ...old, deadline, joined: true });
      peer.send('joined');
      socket.send('joined');
    }
    await this.ctx.storage.setAlarm(deadline);
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(socket: WebSocket, message: ArrayBuffer | string) {
    const now = Date.now();
    const meta: Member | null = socket.deserializeAttachment();
    const sockets = this.active();
    const peer = sockets.find((s) => s !== socket);
    const other: Member | undefined = peer?.deserializeAttachment();
    if (
      !meta ||
      !peer ||
      !other ||
      !sockets.includes(socket) ||
      sockets.length !== 2 ||
      !meta.joined ||
      !other.joined ||
      meta.pair !== other.pair ||
      meta.side === other.side ||
      meta.deadline <= now
    ) {
      this.closePair(socket);
      return;
    }
    const web = meta.lane === 'visit' || meta.lane === 'computer';
    const owner = meta.side === 'desk' && web;
    // 65,536 UTF-16 units may need six bytes each in escaped JSON.
    const max = owner ? 8 * 1024 * 1024 + 16 : web ? 512 * 1024 : 128 * 1024;
    if (typeof message === 'string' || message.byteLength > max || message.byteLength < 16) {
      this.closePair(socket, 4002);
      return;
    }
    if (now - meta.bucket >= 60_000) {
      meta.bucket = now;
      meta.frames = 0;
      meta.bytes = 0;
    }
    meta.frames += 1;
    meta.bytes += message.byteLength;
    if (meta.frames > 600 || meta.bytes > (owner ? 128 : 4) * 1024 * 1024) {
      this.closePair(socket, 4003);
      return;
    }
    socket.serializeAttachment(meta);
    try {
      peer.send(message);
    } catch {
      this.closePair(socket);
    }
  }

  webSocketClose(socket: WebSocket) {
    this.closePair(socket);
  }
  webSocketError(socket: WebSocket) {
    this.closePair(socket);
  }
  async alarm() {
    let next = Infinity;
    for (const socket of this.active()) {
      const meta: Member | null = socket.deserializeAttachment();
      if (!meta || meta.deadline <= Date.now()) socket.close(4001, 'expired');
      else next = Math.min(next, meta.deadline);
    }
    if (Number.isFinite(next)) await this.ctx.storage.setAlarm(next);
  }
}
