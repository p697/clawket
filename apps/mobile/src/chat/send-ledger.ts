import { splitMessageQueueScopeKey, type QueuedMessage } from './messageQueue';
import { getSendFiles, type SendRecord } from './send-files';

/**
 * What became of each message whose dispatch has begun, by nonce. It is written
 * before the Agent is called, so that no restart, second owner or repeated
 * command can send the same message twice.
 *
 * A waiting message has no record: it is in the queue under the same nonce.
 */

/** Right before the Agent is called. False means that it must not be called. */
export function beginSend(scopeKey: string | null, message: QueuedMessage & { nonce: string }): boolean {
  const scope = splitMessageQueueScopeKey(scopeKey);
  if (!scope) return true;
  const files = getSendFiles();
  const { sends } = files.of(scope.connectionId);
  if (sends.has(message.nonce)) return false;
  sends.set(message.nonce, {
    session: scope.sessionKey, state: 'started', at: Date.now(),
    message: { ...message, images: message.images.map(image => ({ ...image, base64: '' })) },
  });
  if (files.save(scope.connectionId) || !files.showsWaiting(scope.connectionId, message.nonce)) return true;
  // After a restart the disk would offer this message as one that never left.
  sends.delete(message.nonce);
  return false;
}

/** The Agent was provably never called. The caller has put the message back or shown it as unsent. */
export function withdrawSend(scopeKey: string | null, nonce: string): void {
  change(scopeKey, nonce, () => undefined);
}

/** `message` is for one that was settled before and may not have arrived after all: its record has no text any more. */
export function settleSend(
  scopeKey: string | null, nonce: string, to: NonNullable<SendRecord['to']>, message?: QueuedMessage,
): void {
  change(scopeKey, nonce, record => record && {
    session: record.session, state: 'done', to, at: Date.now(),
    ...(to === 'unsure' ? { message: message ?? record.message } : {}),
  });
}

/** The user took back a waiting message, or let go of one that may not have arrived. */
export function closeSend(scopeKey: string | null, nonce: string): void {
  change(scopeKey, nonce, (_, session) => ({ session, state: 'closed', at: Date.now() }));
}

/** The conversation it was written for exists now. */
export function moveSend(scopeKey: string | null, nonce: string): void {
  change(scopeKey, nonce, (record, session) => (record?.state === 'started' ? { ...record, session } : record));
}

/** What became of a message of this connection, whichever conversation it was for. */
export function sendRecord(connectionId: string, nonce: string): SendRecord | undefined {
  return getSendFiles().of(connectionId).sends.get(nonce);
}

/** Whatever became of it. A message that waits is not known here. */
export function knowsSend(scopeKey: string | null, nonce: string): boolean {
  const scope = splitMessageQueueScopeKey(scopeKey);
  return scope !== null && getSendFiles().of(scope.connectionId).sends.has(nonce);
}

/** Oldest first. */
export function unsureSends(scopeKey: string | null): QueuedMessage[] {
  const scope = splitMessageQueueScopeKey(scopeKey);
  if (!scope) return [];
  return [...getSendFiles().of(scope.connectionId).sends.values()]
    .flatMap(({ session, to, message }) => session === scope.sessionKey && to === 'unsure' && message ? [message] : []);
}

/** With a session key only that conversation, otherwise the whole connection. */
export function clearSends(connectionId: string, sessionKey?: string): void {
  const files = getSendFiles();
  const { sends } = files.of(connectionId);
  const before = sends.size;
  for (const [nonce, { session }] of sends) {
    if (sessionKey === undefined || session === sessionKey) sends.delete(nonce);
  }
  if (sends.size < before) files.save(connectionId);
  if (sessionKey !== undefined) files.dropRestored(connectionId, sessionKey);
}

function change(
  scopeKey: string | null,
  nonce: string,
  next: (record: SendRecord | undefined, session: string) => SendRecord | undefined,
): void {
  const scope = splitMessageQueueScopeKey(scopeKey);
  if (!scope) return;
  const files = getSendFiles();
  const { sends } = files.of(scope.connectionId);
  const record = sends.get(nonce);
  const changed = next(record, scope.sessionKey);
  if (changed === record) return;
  if (changed) sends.set(nonce, changed);
  else sends.delete(nonce);
  files.save(scope.connectionId);
}
