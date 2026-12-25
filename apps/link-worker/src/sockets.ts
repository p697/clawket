import type { Budget, Span } from './budget';

/**
 * What a socket is. It is kept in the socket's own attachment, because the memory of a room is
 * gone after ten quiet seconds while its sockets stay. An attachment holds 16 KB.
 */
export type Tag =
  /** A computer that was asked to prove the room is its own. `address` is hashed, and only there while the room is new. */
  | { k: 'asked'; at: number; room: string; host: string; nonce: string; address?: string }
  /** Its answer is being checked. The nonce is spent. */
  | { k: 'checking'; at: number }
  /** The computer of this room since `at`: the push keys it named, their actions, what it may still say, and whether it dialled loopback. */
  | { k: 'proven'; at: number; kids?: string[]; acts: Map<string, Span>; said: Budget; local?: true }
  /** A device. `kept`: the computer recognised it. `up` is what it may send, `down` what it may be sent. */
  | { k: 'device'; at: number; id: number; kept: boolean; up: Budget; down: Budget; bytes: number }
  /** Closed from here. The runtime still delivers what its other side sends, for as long as that one keeps it open. */
  | { k: 'gone' };

type Kind = Tag['k'];
type Tagged<K extends Kind> = Extract<Tag, { k: K }>;

/** A socket with what it was when the list was made. */
export interface Member<K extends Kind = Kind> {
  socket: WebSocket;
  tag: Tagged<K>;
}

export const tagOf = (socket: WebSocket): Tag => (socket.deserializeAttachment() as Tag | null) ?? { k: 'gone' };

export function setTag(socket: WebSocket, tag: Tag): void {
  socket.serializeAttachment(tag);
}

export function membersOf<K extends Kind>(sockets: Iterable<WebSocket>, ...kinds: K[]): Member<K>[] {
  return [...sockets].flatMap((socket) => {
    const tag = tagOf(socket);
    return (kinds as Kind[]).includes(tag.k) ? [{ socket, tag: tag as Tagged<K> }] : [];
  });
}

/** Words of the room. A socket that just broke is not an error: its close event follows. */
export function say(socket: WebSocket, words: object): void {
  send(socket, JSON.stringify(words));
}

export function send(socket: WebSocket, frame: string | Uint8Array): void {
  try {
    socket.send(frame);
  } catch {
    // Handled when the socket is reported closed.
  }
}
