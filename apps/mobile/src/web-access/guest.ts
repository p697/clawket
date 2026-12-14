import { connectLink, isPacket, type Lane, type Link, type Packet } from './channel';

export type Reply = { status: number; data: unknown };
export type Guest = {
  call(op: string, args?: Packet): Promise<Reply>;
  close(): void;
};
export type SocketFactory = (path: string) => WebSocket;
export type CloseReason = 'offline' | 'expired' | 'ended';
type Pending = {
  resolve(value: Reply): void;
  reject(error: Error): void;
  timeout: ReturnType<typeof setTimeout>;
};

export function joinRoom(
  key: string,
  lane: Lane,
  events: {
    waiting?(): void;
    opened(guest: Guest): void;
    closed(reason: CloseReason): void;
  },
  factory?: SocketFactory,
): Guest {
  let next = 0;
  let opened = false;
  let active: Link | undefined;
  let handshake: ReturnType<typeof setTimeout> | undefined;
  const pending = new Map<number, Pending>();
  function fail(id: number) {
    const call = pending.get(id);
    if (!call) return;
    pending.delete(id);
    clearTimeout(call.timeout);
    call.reject(Error('disconnected'));
  }
  const guest: Guest = {
    async call(op, args = {}) {
      if (!opened || !active || pending.size >= 16) throw Error('unavailable');
      const id = ++next;
      return new Promise<Reply>((resolve, reject) => {
        const timeout = setTimeout(() => fail(id), lane === 'visit' || lane === 'computer' || op === 'desktop.invite' ? 60_000 : 20_000);
        pending.set(id, { resolve, reject, timeout });
        try {
          active!.send({ id, op, args });
        } catch {
          fail(id);
          active?.close();
        }
      });
    },
    close: () => link.close(),
  };
  const link = connectLink(
    key,
    lane,
    'guest',
    {
      waiting: events.waiting,
      ready(socket) {
        active = socket;
        handshake = setTimeout(() => socket.close(), 12_000);
        socket.send({ type: 'confirm' });
      },
      message(packet) {
        if (!opened) {
          if (packet.type !== 'ready') throw Error('invalid_handshake');
          clearTimeout(handshake);
          opened = true;
          events.opened(guest);
          return;
        }
        if (
          typeof packet.id !== 'number' ||
          typeof packet.status !== 'number' ||
          (packet.status !== 200 && !isPacket(packet.data))
        )
          throw Error('invalid_response');
        const call = pending.get(packet.id);
        if (!call) return;
        clearTimeout(call.timeout);
        pending.delete(packet.id);
        call.resolve({ status: packet.status, data: packet.data });
      },
      closed(reason) {
        active = undefined;
        opened = false;
        clearTimeout(handshake);
        for (const id of pending.keys()) fail(id);
        events.closed(reason);
      },
    },
    factory,
  );
  return guest;
}
