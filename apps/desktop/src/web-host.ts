import {
  connectLink,
  isPacket,
  type Packet,
  type Lane,
  type Link,
} from '../../mobile/src/web-access/channel';
import type { SocketFactory } from '../../mobile/src/web-access/guest';
import { Denied } from './access';
import { object, str } from './conversations';
import { knownIssues } from './issues';

type Events = {
  listening?(): void;
  opened(): void;
  request(op: string, args: Packet): Promise<unknown>;
  sent?(op: string): void;
  closed(): void;
};

// Private application messages, scoped by the caller. No generic Bridge
// method, bearer or server response is exposed to the rendezvous service.
export function serveLink(key: string, lane: Lane, events: Events, factory?: SocketFactory): Link {
  let opened = false;
  let last = 0;
  let outstanding = 0;
  let handshake: ReturnType<typeof setTimeout> | undefined;
  let active = true;
  function reply(id: number, status: number, data: unknown) {
    if (!active) return;
    try {
      link.send({ id, status, data });
    } catch (e) {
      if (e instanceof Error && e.message === 'frame_too_large') {
        try {
          link.send({ id, status: 409, data: { error: 'frame_too_large' } });
          return;
        } catch {
          /* end the connection below */
        }
      }
      link.close();
    }
  }
  async function process(id: number, op: string, args: Packet) {
    outstanding += 1;
    try {
      const data = await events.request(op, args);
      reply(id, 200, data);
      events.sent?.(op);
    } catch (e) {
      const code = str(object(e).code);
      reply(id, e instanceof Denied ? 403 : 409, { error: knownIssues.has(code) ? code : 'unavailable' });
    } finally {
      outstanding -= 1;
    }
  }
  const link = connectLink(
    key,
    lane,
    'desk',
    {
      waiting: events.listening,
      ready(socket) {
        handshake = setTimeout(() => socket.close(), 12_000);
      },
      message(packet) {
        if (!opened) {
          if (packet.type !== 'confirm') throw new Denied();
          clearTimeout(handshake);
          events.opened();
          opened = true;
          link.send({ type: 'ready' });
          return;
        }
        if (
          packet.id !== last + 1 ||
          typeof packet.op !== 'string' ||
          !isPacket(packet.args) ||
          Object.hasOwn(packet.args, 'op') ||
          outstanding >= 16
        )
          throw new Denied();
        last = packet.id;
        void process(last, packet.op, packet.args);
      },
      closed() {
        active = false;
        clearTimeout(handshake);
        events.closed();
      },
    },
    factory,
  );
  return link;
}
