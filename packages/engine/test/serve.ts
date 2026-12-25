import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import { listen } from '../src/owner/endpoint';
import type { Opened, Served } from '../src/start';

/** What the loopback API of the contract looks like from outside, over an Agent that a test plays. */
export interface Fake {
  turns: number;
  /** Everything a client asked for, in order. */
  asked: { path: string; headers: IncomingMessage['headers']; body?: { c: string; p: Record<string, unknown> } }[];
  told: unknown[];
  interrupted: number;
  /** Answers instead of the usual ones. */
  answer?: (request: IncomingMessage, response: ServerResponse, body: string) => boolean;
  emit(event: unknown): void;
  /** How many listen to the events. */
  streams(): number;
}

export function fake(): Fake & { serve: (opened: Opened) => Promise<Served> } {
  const sockets = new Set<WebSocket>();
  const played: Fake = {
    turns: 0, asked: [], told: [], interrupted: 0, streams: () => sockets.size,
    emit: (event) => sockets.forEach((socket) => socket.send(typeof event === 'string' ? event : JSON.stringify(event))),
  };

  const serve = async ({ info, token, retire, receipts }: Opened): Promise<Served> => {
    let isClosing = false;
    const json = (response: ServerResponse, status: number, data: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(data));
    };
    const answer = async (request: IncomingMessage, response: ServerResponse) => {
      const parts: Buffer[] = [];
      for await (const part of request) parts.push(part as Buffer);
      const text = Buffer.concat(parts).toString('utf8');
      const path = request.url!;
      if (request.headers['x-clawket'] !== token) return json(response, 401, {});
      if (path === '/v1/info') return json(response, 200, { v: 1, ...info });
      played.asked.push({ path, headers: request.headers, ...(text && { body: JSON.parse(text) }) });
      if (played.answer?.(request, response, text)) return undefined;
      const { c, p } = JSON.parse(text || '{}') as { c: string; p: Record<string, string> };
      if (c === 'retire') {
        const left = retire(p.version!, p.when as 'idle' | 'now');
        return left ? json(response, 200, left) : json(response, 400, { code: 'refused', error: { say: 'error.unsupported' } });
      }
      if (isClosing) return json(response, 400, { code: 'offline' });
      if (c !== 'send') return json(response, 200, { ok: true });
      const id = { device: 'here', nonce: p.nonce! };
      return json(response, 200, await receipts.once(id, { work: async (mark) => { mark(); return { to: 'sent' }; } }));
    };
    const server = createServer((request, response) => void answer(request, response));
    const events = new WebSocketServer({ noServer: true });
    server.on('upgrade', (request, socket, head) => {
      if (isClosing || request.url !== '/v1/events' || request.headers['x-clawket'] !== token) return void socket.destroy();
      played.asked.push({ path: request.url, headers: request.headers });
      events.handleUpgrade(request, socket, head, (client) => {
        sockets.add(client);
        client.on('close', () => sockets.delete(client));
        client.on('message', (data) => played.told.push(JSON.parse(String(data))));
        client.send(JSON.stringify({ t: 'hello', host: { version: info.version }, items: [] }));
      });
    });
    return {
      port: await listen(server, { CLAWKET_ENGINE_PORT: '0' }),
      turns: () => played.turns,
      interrupt: async () => { played.interrupted += 1; played.turns = 0; },
      close: async () => {
        isClosing = true;
        await new Promise<void>((resolve) => {
          server.close(() => resolve());
          sockets.forEach((socket) => socket.terminate());
        });
      },
    };
  };
  return Object.assign(played, { serve });
}
