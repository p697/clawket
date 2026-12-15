import type { History, Thread, HistoryMessage } from './model';
import type { ChatMessage } from '@clawket/agent-protocol';
import { formatPreviewLine, sanitizeDisplayText } from '../../mobile/src/utils/message-display';

// Some runtimes stream tools and a reply before writing the user's prompt to history.
// Place the local copy at the original send boundary, never after the agent's response.
export type Echo = {
  nonce: string;
  sentAt?: number;
  after?: string;
  transcript?: string;
  text: string;
  image?: NonNullable<ChatMessage['attachments']>[number];
};
export function withEcho(messages: ChatMessage[], echo?: Echo) {
  return pendingTimeline(messages, undefined, undefined, echo);
}

// Some backends omit a request ID or return the same one for identical
// prompts. Match each real user turn at most once, against the unmodified
// history. A visual text match is never a send receipt.
export function pendingTimeline(
  history: HistoryMessage[],
  transcript?: string,
  echoes?: Echo[],
  latest?: Echo,
) {
  if (!echoes?.length && !latest) return history;
  const turns = latest ? [...(echoes || []), latest] : echoes || [];
  const insertions = new Map<number, HistoryMessage[]>();
  let next = 0;
  for (const echo of turns) {
    if (echo.transcript && echo.transcript !== transcript) continue;
    const actual = history.findIndex((m) => m.role === 'user' && m.idempotencyKey === echo.nonce);
    if (actual >= 0) {
      next = Math.max(next, actual + 1);
      continue;
    }
    const after = echo.after === undefined ? 0 : history.findLastIndex((m) => m.id === echo.after) + 1;
    if (!after && echo.after !== undefined) continue;
    const at = Math.max(next, after);
    const first = history.findIndex((m, i) => i >= at && m.role === 'user');
    if (first >= 0 && !history[first].idempotencyKey && history[first].text === echo.text) {
      next = first + 1;
      continue;
    }
    const local = insertions.get(at) ?? [];
    local.push({
      id: 'local-' + echo.nonce,
      timestampMs: echo.sentAt,
      idempotencyKey: echo.nonce,
      role: 'user',
      text: echo.text,
      attachments: echo.image ? [echo.image] : undefined,
    });
    insertions.set(at, local);
    next = at;
  }
  if (!insertions.size) return history;
  const result: HistoryMessage[] = [];
  for (let i = 0; i <= history.length; i++) {
    const local = insertions.get(i);
    if (local) result.push(...local);
    if (i < history.length) result.push(history[i]);
  }
  return result;
}

// A catalog can lag a completed transcript. Never replace an outstanding
// request, live progress or a demonstrably newer catalog with a past reply.
export function recentReply(t: Pick<Thread, 'active' | 'attention' | 'updated'>, h: History) {
  const m = h.messages.at(-1);
  if (
    t.active ||
    t.attention ||
    h.run ||
    h.partial ||
    h.questions.length ||
    h.approvals.length ||
    m?.role !== 'assistant'
  )
    return;
  if (m.timestampMs && m.timestampMs < t.updated && !m.id.startsWith('reply-')) return;
  // Keep line boundaries until the shared formatter has removed block markers.
  return formatPreviewLine(m.text.slice(0, 4096))?.slice(0, 130);
}

// Only stitch adjacent history windows when the seam is still visible.
// After a long sleep the whole window may have moved past our last message.
export function sameTranscript(previous: History, next: History, sameConnection: boolean) {
  return previous.transcript === next.transcript && (sameConnection || !!next.transcript);
}
// Some adapters have a short empty snapshot while persisting a turn.
// Live tools/comments are overlays and cannot replace older conversation.
export function retainDuringRun(previous: History, next: History) {
  if ((next.persistedCount ?? next.messages.length) !== 0 || (!next.run && !next.messages.length)) return;
  const prefix = previous.messages.slice(0, previous.persistedCount ?? previous.messages.length);
  if (!prefix.length) return;
  next.persistedCount = prefix.length;
  next.messages = prefix.concat(next.messages);
  next.before = previous.before;
  next.cursor = previous.cursor;
}

export function historyOverlap(previous: History, next: History) {
  if (previous.transcript !== next.transcript) return -1;
  const first = next.messages[0];
  if (!first) return previous.messages.length ? -1 : 0;
  const index = previous.messages.findIndex((m) => m.id === first.id && m.role === first.role);
  if (index < 0) return -1;
  // Positional fallbacks cannot prove a shifted page boundary.
  if (first.temporaryId || previous.messages[index].temporaryId)
    return index === 0 && first.text === previous.messages[index].text ? 0 : -1;
  if (previous.messages.findLastIndex((m) => m.id === first.id) !== index) return -1;
  return index;
}

// A reset might have happened on another device while asleep. Join the
// local prefix only at a confirmed row, never across an unknown gap.
export function bridgeReset(visible: HistoryMessage[], earlier: HistoryMessage[]) {
  const first = earlier[0]?.id;
  const at = first?.startsWith('gw:') ? visible.findIndex((m) => m.id === first) : -1;
  return at > 0
    ? { rows: visible.slice(0, at).concat(earlier), keptPrefix: true }
    : { rows: earlier, keptPrefix: false };
}

// Keep page overlap and tool correlation separate from the message text.
// Two identical user prompts are still two messages.
export function gatewayTimeline(messages: ChatMessage[]) {
  const out: HistoryMessage[] = [];
  const seen = new Set<string>();
  const calls = new Map<string, number>();
  for (const m of messages as HistoryMessage[]) {
    if (m.id.startsWith('gw:')) {
      if (seen.has(m.id)) continue;
      seen.add(m.id);
    }
    if (m.boundary === 'reset') calls.clear();
    const id = m.tool?.callId;
    if (!id || !m.tool) {
      if (m.text.trim() || m.tool || m.attachments?.length) out.push(m);
      continue;
    }
    const index = calls.get(id);
    if (index === undefined) {
      calls.set(id, out.length);
      out.push(m);
      continue;
    }
    const prior = out[index],
      first = prior.tool!;
    out[index] = {
      ...prior,
      attachments: prior.attachments ?? m.attachments,
      tool: {
        ...first,
        name: first.name === '工具' ? m.tool.name : first.name,
        status: m.tool.status === 'unknown' ? first.status : m.tool.status,
        input: first.input ?? m.tool.input,
        output: m.tool.output ?? first.output,
      },
    };
  }
  return out;
}

// Codex app directives are not prose (see directives.ts). Copying, search
// and reading marks see the same text as the bubble. A progress note that was
// only a directive has nothing to show, and dropping it lets the steps around
// it read as one group.
export function withoutDirectiveRows(messages: HistoryMessage[]) {
  let changed = false;
  const kept: HistoryMessage[] = [];
  for (const m of messages) {
    const text = m.role === 'assistant' ? sanitizeDisplayText(m.text) : m.text;
    if (text === m.text) kept.push(m);
    else {
      changed = true;
      if (text.trim() || m.attachments?.length) kept.push({ ...m, text });
    }
  }
  return changed ? kept : messages;
}
