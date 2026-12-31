import { serializeControlEnvelope } from './control';
import type { RelayRuntime } from './runtime';
import type { SocketAttachment } from './types';

export const OWNER_PRESENCE_EVENT = 'owner_presence';

export type OwnerPresence = { online: true } | { online: false; lastSeenAt?: number };

/** What this room can say about its computer right now; an unknown time is left out, never guessed. */
export function readOwnerPresence(runtime: RelayRuntime): OwnerPresence {
  if (runtime.gatewaySocket?.readyState === WebSocket.OPEN) return { online: true };
  const lastSeenAt = Math.max(runtime.owner?.seenAt ?? 0, runtime.owner?.closedAt ?? 0);
  return { online: false, ...(lastSeenAt > 0 ? { lastSeenAt } : {}) };
}

/**
 * Only a full client that connected with `presence=1` is told. Released clients
 * must keep receiving exactly the bytes they always did, so nothing is sent on
 * a guess from the app version.
 */
export function sendOwnerPresence(socket: WebSocket, presence: OwnerPresence): void {
  if (socket.readyState !== WebSocket.OPEN) return;
  const attachment = socket.deserializeAttachment() as SocketAttachment | null;
  if (attachment?.role !== 'client' || !attachment.presence || attachment.authScope === 'pairing') return;
  try {
    socket.send(serializeControlEnvelope({ type: 'control', event: OWNER_PRESENCE_EVENT, ...presence }));
  } catch { /* A socket that is going away learns the state when it connects again. */ }
}

export function broadcastOwnerPresence(runtime: RelayRuntime, presence: OwnerPresence): void {
  for (const socket of runtime.clients.values()) sendOwnerPresence(socket, presence);
}
