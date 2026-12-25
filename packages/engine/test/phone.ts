import { Server } from 'node:net';
import { KeyPair, createChannel, readInvite, type ChannelEvent, type DeviceChannel, type Invite, type Socket } from '@clawket/link';
import type { SourceEvent } from '@clawket/inbox';
import { vi } from 'vitest';
import WebSocket from 'ws';

/** Stands for this computer on a local network: a device never dials the loopback address, and no invitation names it. */
export const NEAR = '192.168.77.1';
/** Lets the engine listen on that address, which leads here. */
export function listenHere(): void {
  const listen = Server.prototype.listen as (this: Server, ...args: any[]) => Server;
  vi.spyOn(Server.prototype, 'listen').mockImplementation(function here(this: Server, options: any, ...rest: any[]) {
    return listen.call(this, options?.host === NEAR ? { ...options, host: '127.0.0.1' } : options, ...rest);
  } as typeof listen);
}
/** Stands for the local relay: a device dials https alone. */
export const RELAY = 'https://relay.test';

type Said = { t: string } & Record<string, any>;

/** A phone as the page drives it: the real channel over real sockets, with only the two addresses above exchanged. */
export class Phone {
  readonly events: ChannelEvent[] = [];
  /** What the computer sent, `hello` first. */
  readonly said: Said[] = [];
  readonly channel: DeviceChannel;
  readonly #sockets = new Set<WebSocket>();

  constructor(invite: Pick<Invite, 'pub' | 'room'> & { code?: string }, reach: { port?: number; relay?: string }, readonly self = KeyPair.create(), name = 'Phone') {
    this.channel = createChannel({
      link: { pub: invite.pub, room: invite.room, invited: RELAY, relay: RELAY, near: reach.port === undefined ? [] : [{ host: NEAR, port: reach.port }] },
      self,
      dial: (url) => {
        const socket = new WebSocket(url.replace(`//${NEAR}:`, '//127.0.0.1:').replace(/^wss:\/\/relay\.test/, (reach.relay ?? 'http://127.0.0.1:1').replace(/^http/, 'ws')));
        socket.on('error', () => {});
        this.#sockets.add(socket);
        socket.on('close', () => this.#sockets.delete(socket));
        return socket as unknown as Socket;
      },
      official: RELAY,
      app: 'test',
      lang: 'en',
      ...(invite.code !== undefined && { claim: { code: invite.code, name, kind: 'phone' } }),
    });
    this.channel.on((event) => {
      this.events.push(event);
      if (event.t === 'event') this.said.push(event.event as Said);
    });
    this.channel.connect();
  }

  get sockets(): number { return this.#sockets.size; }
  /** The last `hello`, or an error. */
  get hello(): Extract<SourceEvent, { t: 'hello' }> {
    return this.said.filter(({ t }) => t === 'hello').at(-1) as unknown as Extract<SourceEvent, { t: 'hello' }>;
  }
  get down(): string | undefined {
    const last = this.events.filter(({ t }) => t !== 'event').at(-1);
    return last?.t === 'down' ? last.why : undefined;
  }
  async ask(name: string, params: unknown = {}): Promise<any> {
    const reply = await this.channel.request(name, params);
    return reply.ok ? reply.json ?? reply.data : { code: reply.code, error: reply.error };
  }
  close(): void { this.channel.close(); }
}

export function read(url: string): Invite {
  const invite = readInvite(url);
  if (!invite || invite === 'newer') throw new Error('No invitation');
  return invite;
}
