import { createHash } from 'node:crypto';
import type { QueueReceipt } from '@clawket/agent-protocol';
import { CodexRpcError, type CodexRpc } from './rpc.js';

type QueueRejection = Extract<QueueReceipt, { status: 'rejected' }>['reason'];
export const rejected = (reason: QueueRejection): QueueReceipt => ({ status: 'rejected', reason });

type Fingerprint = { hash: string; status: 'unknown' | 'queued' };
export type QueueIndex = { queueReceipts?: Record<string, Fingerprint> };
type Submission = { idempotencyKey: string; message: string };
const digest = (value: string) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function isSubmission(params: Record<string, unknown>): params is Submission & { sessionKey: string } {
  return typeof params.sessionKey === 'string'
    && typeof params.message === 'string' && params.message.length <= 128000 && !!params.message.trim()
    && typeof params.idempotencyKey === 'string' && !!params.idempotencyKey && params.idempotencyKey.length <= 200
    && Object.keys(params).every(key => ['sessionKey', 'message', 'idempotencyKey'].includes(key));
}

/** Undefined only when no queue reservation exists. Never derive execution state from this record. */
export function queueReceipt(index: QueueIndex, key: string, message?: string): QueueReceipt | undefined {
  const id = digest(key), receipts = index.queueReceipts;
  if (receipts === undefined) return;
  if (!receipts || typeof receipts !== 'object' || Array.isArray(receipts)) return { status: 'unknown' };
  if (!Object.hasOwn(receipts, id)) return;
  const receipt = receipts[id];
  if (!receipt || !/^[0-9a-f]{64}$/.test(receipt.hash)) return { status: 'unknown' };
  if (message !== undefined && receipt.hash !== digest(message)) return rejected('conflict');
  return { status: receipt.status === 'queued' ? 'queued' : 'unknown' };
}

/** Earliest verified API. The version alone is insufficient: probe the specific thread as well. */
export function supportsNativeQueue(version: string | undefined): boolean {
  const match = /^0\.(\d+)\.\d+(?:-[0-9A-Za-z.-]+)?$/.exec(version ?? '');
  return !!match && Number(match[1]) >= 167 && !match[0].startsWith('0.167.0-');
}

export async function checkNativeQueue(rpc: CodexRpc, threadId: string, cwd: string): Promise<QueueRejection | undefined> {
  try {
    const { thread } = await rpc.request('thread/read', { threadId, includeTurns: false });
    if (thread?.id !== threadId || thread.cwd !== cwd || thread.ephemeral !== false
      || thread.parentThreadId != null || thread.attachedToThreadId != null
      || !['cli', 'vscode', 'appServer', 'exec'].includes(thread.source)) return 'unavailable';
    // Codex's persisted view has no live direct-input capability. Its native queue
    // accepts unloaded top-level threads, but refuses spawned agents. Never accept
    // an explicit denial or treat an absent/invalid field as the persisted form.
    const persisted = thread.status?.type === 'notLoaded' && thread.canAcceptDirectInput === null;
    if (!persisted && thread.canAcceptDirectInput !== true) return 'unavailable';
    // One local item at most. Never forward, log or cache its content.
    const page = await rpc.request('thread/queue/list', { threadId, limit: 1 });
    if (!Array.isArray(page?.data) || page.data.length > 1) return 'unavailable';
    return undefined;
  } catch (error) {
    return error instanceof CodexRpcError && error.code === 'native_queue_unsupported' ? 'unsupported' : 'unavailable';
  }
}

/** Called in the same per-session critical section as normal prompts and management changes. */
export async function enqueueNativeText(rpc: CodexRpc, threadId: string, index: QueueIndex, save: () => void,
  { idempotencyKey, message }: Submission): Promise<QueueReceipt> {
  const receipts = index.queueReceipts ??= {};
  if (Object.keys(receipts).length >= 10000) return rejected('full');
  const key = digest(idempotencyKey);
  const reservation: Fingerprint = { hash: digest(message), status: 'unknown' };
  receipts[key] = reservation;
  // Persist first: a crash, timeout or malformed reply must never turn into a second enqueue.
  try { save(); } catch { delete receipts[key]; return rejected('unavailable'); }
  try {
    const input = [{ type: 'text', text: message, text_elements: [] }];
    const { queuedSubmission: ack } = await rpc.request('thread/queue/add', { threadId, input, clientUserMessageId: idempotencyKey });
    if (typeof ack?.id !== 'string' || !ack.id.trim() || ack.clientUserMessageId !== idempotencyKey
      || !Array.isArray(ack.input) || ack.input.length !== 1 || ack.input[0]?.type !== 'text'
      || ack.input[0].text !== message) return { status: 'unknown' };
    reservation.status = 'queued';
    // An earlier durable reservation still blocks replay if writing the positive receipt fails.
    try { save(); } catch { /* After restart the outcome will be unknown. */ }
    return { status: 'queued' };
  } catch (error) {
    if (error instanceof CodexRpcError && error.outcome === 'rejected'
      && (error.code === 'native_queue_full' || error.code === 'native_queue_unsupported')) {
      // These exact pre-dispatch errors prove no submission was accepted.
      delete receipts[key];
      try { save(); } catch { /* A stale reservation still fails closed on restart. */ }
      return rejected(error.code === 'native_queue_full' ? 'full' : 'unsupported');
    }
    return { status: 'unknown' };
  }
}
