import type { ChatMessage, Usage } from '@clawket/agent-protocol';
import { DshFault } from './errors.js';

/** Measured against dsh 0.2.2-rc.5; other generations are refused rather than guessed. */
export const DSH_LOG_VERSIONS: ReadonlySet<number> = new Set([4]);

export interface DshHeader {
  id: string;
  version: number;
  cwd: string;
  createdAt: number;
  /** Subagent and forked children carry depth above zero; only root conversations are listed. */
  delegationDepth: number;
  parentSession?: string;
}
export interface DshEvent { type: string; seq?: number; time?: number; data?: Record<string, unknown> }
export interface DshLog { header: DshHeader; events: DshEvent[]; truncated: boolean }

export interface DshTurnUsage { time: number; model?: string; input: number; output: number; cacheRead: number; cacheWrite: number }
export interface DshSummary {
  title?: string;
  model?: string;
  provider?: string;
  /** Last human-visible message (user prompt or assistant text). */
  lastActivityAt: number | null;
  preview?: string;
  /** A turn started and has not ended in the log: the owner is still working. */
  turnOpen: boolean;
  usage: DshTurnUsage[];
}

type Json = Record<string, unknown>;
const object = (value: unknown): value is Json => !!value && typeof value === 'object' && !Array.isArray(value);
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const count = (value: unknown) => finite(value) && value >= 0 ? value : 0;

export function parseDshLog(text: string, truncatedInput = false): DshLog {
  const lines = text.split('\n');
  let truncated = truncatedInput;
  let header: DshHeader | undefined;
  const events: DshEvent[] = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (!line.trim()) continue;
    let value: unknown;
    try { value = JSON.parse(line); }
    catch {
      // Only an unterminated last line can be a write in progress.
      if (index === lines.length - 1 || lines.slice(index + 1).every(rest => !rest.trim())) { truncated = true; break; }
      throw new DshFault('DeepSeek Harness conversation log is corrupted');
    }
    if (!object(value) || typeof value.type !== 'string') throw new DshFault('DeepSeek Harness conversation log is corrupted');
    if (!header) {
      if (value.type !== 'session' || typeof value.id !== 'string' || !value.id || typeof value.cwd !== 'string' || !finite(value.version)) {
        throw new DshFault('DeepSeek Harness conversation log has no valid header');
      }
      if (!DSH_LOG_VERSIONS.has(value.version)) throw new DshFault('This DeepSeek Harness version stores conversations in a format Clawket does not read yet. Update Clawket.');
      header = { id: value.id, version: value.version, cwd: value.cwd, createdAt: finite(value.createdAt) ? value.createdAt : 0,
        delegationDepth: finite(value.delegationDepth) ? value.delegationDepth : 0,
        ...(typeof value.parentSession === 'string' ? { parentSession: value.parentSession } : {}) };
      continue;
    }
    events.push({ type: value.type, ...(finite(value.seq) ? { seq: value.seq } : {}), ...(finite(value.time) ? { time: value.time } : {}),
      ...(object(value.data) ? { data: value.data } : {}) });
  }
  if (!header) throw new DshFault('DeepSeek Harness conversation log has no valid header');
  return { header, events, truncated };
}

function textOf(content: unknown, max = 200_000): string {
  if (!Array.isArray(content)) return '';
  return content.filter(object).filter(block => block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text as string).join('\n').slice(0, max);
}
function toolInput(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return value; }
}
function usageOf(value: unknown): Usage | undefined {
  if (!object(value)) return undefined;
  const usage: Usage = { input: count(value.inputTokens), output: count(value.outputTokens),
    cacheRead: count(value.cacheReadTokens), cacheWrite: count(value.cacheWriteTokens) };
  usage.total = finite(value.totalTokens) ? value.totalTokens : usage.input! + usage.output! + usage.cacheRead! + usage.cacheWrite!;
  return usage;
}

/** Human prompts only: runtime context, skill catalogues and clocks are written as user messages too. */
function isHumanPrompt(data: Json): boolean {
  return object(data.source) && data.source.kind === 'user';
}

/** Read-only projection of the native log into phone rows. Native message and call IDs are kept. */
export function dshHistory(events: readonly DshEvent[]): ChatMessage[] {
  const rows: ChatMessage[] = [];
  const tools = new Map<string, ChatMessage>();
  const seen = new Set<string>();
  for (const event of events) {
    const data = event.data;
    if (!data) continue;
    const time = finite(event.time) ? { timestampMs: event.time } : {};
    if (event.type === 'user/message' && isHumanPrompt(data)) {
      const id = typeof data.id === 'string' ? data.id : `seq:${event.seq}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const text = textOf(data.content);
      if (text.trim()) rows.push({ id, role: 'user', text, ...time });
      continue;
    }
    if (event.type === 'assistant/message' && object(data.message)) {
      const message = data.message;
      const id = typeof message.id === 'string' ? message.id : `seq:${event.seq}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const source = object(message.source) ? message.source : {};
      const model = typeof source.model === 'string' ? source.model : undefined;
      const content = Array.isArray(message.content) ? message.content.filter(object) : [];
      let lastText: ChatMessage | undefined;
      content.forEach((block, index) => {
        if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
          lastText = { id: `${id}:text:${index}`, role: 'assistant', text: block.text, ...time, ...(model ? { model } : {}) };
          rows.push(lastText);
        } else if (block.type === 'tool-call' && typeof block.id === 'string' && typeof block.name === 'string' && !tools.has(block.id)) {
          const row: ChatMessage = { id: `toolcall_${block.id}`, role: 'tool', text: '', ...time,
            tool: { name: block.name, callId: block.id, status: 'unknown', input: toolInput(block.arguments), ...(finite(event.time) ? { startedAtMs: event.time } : {}) } };
          tools.set(block.id, row);
          rows.push(row);
        }
      });
      const usage = usageOf(data.usage);
      if (lastText && usage) lastText.usage = usage;
      continue;
    }
    if (event.type === 'tool/result' && object(data.message)) {
      const callId = typeof data.message.toolCallId === 'string' ? data.message.toolCallId : undefined;
      const row = callId ? tools.get(callId) : undefined;
      // A result whose call predates this log (seeded history) must not masquerade as a message.
      if (!row?.tool) continue;
      row.tool.status = data.message.isError === true ? 'error' : 'success';
      row.tool.output = textOf(data.message.content, 32_000);
      if (finite(event.time)) {
        row.tool.finishedAtMs = event.time;
        if (row.tool.startedAtMs !== undefined) row.tool.durationMs = Math.max(0, event.time - row.tool.startedAtMs);
      }
    }
  }
  return rows;
}

export function dshSummary(events: readonly DshEvent[]): DshSummary {
  let title: string | undefined, model: string | undefined, provider: string | undefined, preview: string | undefined;
  let lastActivityAt: number | null = null;
  let openTurn: number | undefined;
  const usage: DshTurnUsage[] = [];
  for (const event of events) {
    const data = event.data;
    if (!data) continue;
    if (event.type === 'session/title' && typeof data.title === 'string' && data.title.trim()) title = data.title.trim().slice(0, 300);
    else if (event.type === 'turn/start' && finite(data.turn)) openTurn = data.turn;
    else if (event.type === 'turn/end' && finite(data.turn) && data.turn === openTurn) openTurn = undefined;
    else if (event.type === 'user/message' && isHumanPrompt(data)) {
      const text = textOf(data.content, 2_000).trim();
      if (text) { preview = text; if (finite(event.time)) lastActivityAt = event.time; }
    } else if (event.type === 'assistant/message' && object(data.message)) {
      const source = object(data.message.source) ? data.message.source : {};
      if (typeof source.model === 'string') model = source.model;
      if (typeof source.provider === 'string') provider = source.provider;
      const text = textOf(data.message.content, 2_000).trim();
      if (text) { preview = text; if (finite(event.time)) lastActivityAt = event.time; }
      const tokens = usageOf(data.usage);
      if (tokens && finite(event.time)) usage.push({ time: event.time, ...(typeof source.model === 'string' ? { model: source.model } : {}),
        input: tokens.input!, output: tokens.output!, cacheRead: tokens.cacheRead!, cacheWrite: tokens.cacheWrite! });
    }
  }
  return { title, model, provider, lastActivityAt, preview, turnOpen: openTurn !== undefined, usage };
}
