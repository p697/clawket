import type { SessionMessage } from '@anthropic-ai/claude-agent-sdk';
import type { ChatMessage } from '@clawket/agent-protocol';
import { claudeModelId } from './models.js';

/** Fixed text the phone localizes; never Claude's raw provider error. */
export const CLAUDE_SIGNED_OUT_NOTICE = 'Claude Code on your computer needs to sign in. Run claude auth login in a terminal there; Claude Desktop’s sign-in isn’t shared with other apps.';

/** Fixed notice for a turn Claude Code refused because it is signed out; live runs and history share its identity. */
export function claudeSignedOutNotice(nativeId: string): Pick<ChatMessage, 'id' | 'text'> & { role: 'system' } {
  return { id: `claude-signed-out:${nativeId}`, role: 'system', text: CLAUDE_SIGNED_OUT_NOTICE };
}

/**
 * Claude Code records a refused turn as a synthetic assistant reply. The SDK's history drops the entry's
 * `error` field, so the record is recognized by its synthetic model and Claude's own sign-in failure wording.
 */
function signedOutReply(entry: SessionMessage, parts: readonly Block[]): boolean {
  if (entry.type !== 'assistant' || !record(entry.message) || entry.message.model !== '<synthetic>' || parts.length !== 1) return false;
  const text = parts[0].type === 'text' && typeof parts[0].text === 'string' ? parts[0].text : '';
  return /^(?:Failed to authenticate\b|Not logged in\b|OAuth token (?:has expired|has been revoked|revoked)\b)/.test(text);
}

type Block = Record<string, unknown>;

function record(value: unknown): value is Block {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function blocks(value: unknown): Block[] {
  return Array.isArray(value) ? value.filter(record) : [];
}

/**
 * Native transcripts record each entry's ISO `timestamp`; the SDK passes it through although its
 * `SessionMessage` type omits it. Without it every recovered message lost its clock (device review
 * 2026-09-27). Invalid or missing values stay absent rather than inventing a time.
 */
function entryTimestampMs(entry: SessionMessage): number | undefined {
  const value = (entry as SessionMessage & { timestamp?: unknown }).timestamp;
  if (typeof value !== 'string') return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

/** Context a Claude client puts in front of what the person wrote. */
const CLIENT_CONTEXT = /^\s*<(system-reminder|artifact-view-context)(?=[\s>])[^>]*>[\s\S]*?<\/\1>\s*/;
/** A whole user row the system wrote to wake Claude, optionally with a reminder after it. */
const WAKE_NOTICE = /^\s*<(task-notification|side-sessions-event|ci-monitor-event|cross-session-message)(?=[\s>])[^>]*>[\s\S]*<\/\1>\s*(?:<system-reminder>[\s\S]*<\/system-reminder>\s*)?$/;

/** What the person wrote in one text block; undefined when the client wrote all of it. */
function personText(text: string): string | undefined {
  let rest = text;
  while (CLIENT_CONTEXT.test(rest)) rest = rest.replace(CLIENT_CONTEXT, '');
  return rest || rest === text ? rest : undefined;
}

type UserRowFacts = SessionMessage & { isMeta?: unknown; is_meta?: unknown; isCompactSummary?: unknown; origin?: { kind?: unknown } | null };

/** Compaction summaries and client bookkeeping. The SDK drops most of these rows; raw preview tails still hold them. */
function metaRow(entry: UserRowFacts): boolean {
  return entry.isMeta === true || entry.is_meta === true || entry.isCompactSummary === true;
}

/** Native origin decides when recorded; the envelope decides for rows without one. */
function wakeNotice(entry: UserRowFacts, text: string): boolean {
  const origin = entry.origin?.kind;
  return origin === 'task-notification' || (origin !== 'human' && WAKE_NOTICE.test(text));
}

function outputText(content: unknown): string {
  if (typeof content === 'string') return content.slice(0, 32_000);
  return blocks(content).filter(block => block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text).join('\n').slice(0, 32_000);
}

/** Last native main-session model evidence; never infer it from tool output or a subagent. */
export function claudeHistoryModel(messages: readonly SessionMessage[]): string | undefined {
  for (let index = messages.length - 1; index >= 0; index--) {
    const entry = messages[index] as SessionMessage & { isSidechain?: unknown; isCompletedLocalCommand?: unknown };
    if (!entry || typeof entry.uuid !== 'string' || !entry.uuid || entry.parent_tool_use_id || entry.parent_agent_id || entry.isSidechain === true || !record(entry.message)) continue;
    if (entry.type === 'assistant') {
      const model = claudeModelId(entry.message.model);
      if (model) return model;
    }
    if (entry.type !== 'user' || entry.isCompletedLocalCommand !== true) continue;
    const content = entry.message.content;
    const parts = blocks(content);
    const text = typeof content === 'string' ? content
      : parts.length === 1 && parts[0].type === 'text' && typeof parts[0].text === 'string' ? parts[0].text : '';
    if (text.length > 4_000) continue;
    const switched = /^\s*<local-command-stdout>Set model to ([\s\S]*)<\/local-command-stdout>\s*$/.exec(text);
    if (!switched) continue;
    const command = messages[index - 1];
    if (command?.type === 'user' && (command as SessionMessage & { isSidechain?: unknown }).isSidechain !== true
      && !command.parent_tool_use_id && !command.parent_agent_id && record(command.message)) {
      const content = command.message.content;
      const parts = blocks(content);
      const text = typeof content === 'string' ? content
        : parts.length === 1 && parts[0].type === 'text' && typeof parts[0].text === 'string' ? parts[0].text : '';
      const args = /^\s*<command-name>\/model<\/command-name>\s*<command-message>model<\/command-message>\s*<command-args>([^<]*)<\/command-args>\s*$/.exec(text);
      if (args) return claudeModelId(args[1]);
    }
    // Display labels are not model IDs. An unrecognized switch invalidates older evidence.
    return undefined;
  }
  return undefined;
}

/**
 * Read-only projection. Native UUIDs and tool-use IDs survive live/history reconciliation.
 *
 * System-written user rows are never shown. Background work and other conversations wake Claude after a
 * finished reply, so the first row that follows carries `startsTurn`; otherwise clients would read both
 * replies as one turn and fold the earlier one into the work record. A native `end_turn` proves the reply
 * had finished even when the SDK omits the row that woke Claude. Notices that arrive mid-turn split nothing.
 */
export function claudeHistory(messages: readonly SessionMessage[]): ChatMessage[] {
  const result: ChatMessage[] = [];
  const tools = new Map<string, ChatMessage>();
  const seen = new Set<string>();
  let imageBytes = 0;
  /** The reply that currently ends the conversation: which API message said it, and whether a later row is a new turn. */
  let reply: { id: unknown; over: boolean } | undefined;
  const opening = (id: unknown) => (reply?.over && reply.id !== id ? { startsTurn: true as const } : {});
  for (const entry of messages) {
    if (!entry || typeof entry.uuid !== 'string' || seen.has(entry.uuid)
      || entry.parent_tool_use_id || !record(entry.message)) continue;
    seen.add(entry.uuid);
    if (entry.type !== 'user' && entry.type !== 'assistant') continue;
    const content = entry.message.content;
    const timestampMs = entryTimestampMs(entry);
    const time = timestampMs ? { timestampMs } : {};
    const parts: Block[] = typeof content === 'string' ? [{ type: 'text', text: content }] : blocks(content);
    if (signedOutReply(entry, parts)) { result.push({ ...claudeSignedOutNotice(entry.uuid), ...time }); continue; }
    const localText = parts.length === 1 && parts[0].type === 'text' && typeof parts[0].text === 'string' ? parts[0].text : undefined;
    // setModel writes native local-command records into the transcript, not human turns.
    // Match only that complete envelope; ordinary text discussing commands stays visible.
    if (entry.type === 'user' && localText !== undefined && (
      /^\s*<command-name>\/model<\/command-name>\s*<command-message>model<\/command-message>\s*<command-args>[^<]*<\/command-args>\s*$/.test(localText)
      || /^\s*<local-command-stdout>Set model to [\s\S]*<\/local-command-stdout>\s*$/.test(localText)
      || /^\[Request interrupted by user(?: for tool use)?\]$/.test(localText)
      // The client's own note beside an image it showed the model, never typed by a person.
      || /^\[Image: original \d+x\d+, displayed at \d+x\d+\. Multiply coordinates by \d+(?:\.\d+)? to map to original image\.\]$/.test(localText)
    )) continue;
    const apiId = entry.message.id ?? entry.uuid;
    // Synthetic API errors stop with `stop_sequence`; Claude may retry after them on its own, within the turn.
    const over = entry.message.stop_reason === 'end_turn';
    const userText: string[] = [];
    const attachments: NonNullable<ChatMessage['attachments']> = [];
    for (let index = 0; index < parts.length; index++) {
      const block = parts[index];
      if (block.type === 'text' && typeof block.text === 'string' && block.text.length) {
        if (entry.type === 'user') {
          const text = personText(block.text);
          if (text !== undefined) userText.push(text);
          continue;
        }
        result.push({ id: `${entry.uuid}:text:${index}`, role: entry.type, text: block.text, ...time, ...opening(apiId),
          ...(typeof entry.message.model === 'string' ? { model: entry.message.model } : {}) });
        reply = { id: apiId, over };
      } else if (block.type === 'tool_use' && entry.type === 'assistant'
        && typeof block.id === 'string' && typeof block.name === 'string' && !tools.has(block.id)) {
        const row: ChatMessage = { id: `toolcall_${block.id}`, role: 'tool', text: '', ...time, ...opening(apiId),
          tool: { name: block.name, callId: block.id, status: 'unknown', input: block.input } };
        tools.set(block.id, row);
        result.push(row);
        reply = undefined;
      } else if (block.type === 'tool_result' && entry.type === 'user' && typeof block.tool_use_id === 'string') {
        const row = tools.get(block.tool_use_id);
        // A result whose call predates this page must not masquerade as a human message.
        if (row?.tool) {
          row.tool.status = block.is_error === true ? 'error' : 'success';
          row.tool.output = outputText(block.content);
        }
      } else if (block.type === 'image' && entry.type === 'user' && record(block.source)) {
        const { type, media_type: mimeType, data } = block.source;
        if (type !== 'base64' || typeof mimeType !== 'string' || typeof data !== 'string'
          || !/^image\/(png|jpeg|webp|gif)$/.test(mimeType) || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) continue;
        imageBytes += Buffer.byteLength(data);
        if (imageBytes > 5 * 1024 * 1024) continue;
        attachments.push({ type: 'image', mimeType, content: data });
      }
    }
    if (entry.type !== 'user' || metaRow(entry)) continue;
    const text = userText.join('\n');
    if (attachments.length || (userText.length && !wakeNotice(entry, text))) {
      result.push({ id: entry.uuid, role: 'user', text, ...time, ...(attachments.length ? { attachments } : {}) });
      reply = undefined;
    } else if (reply && !parts.some(block => block.type === 'tool_result')) reply.over = true;
  }
  return result;
}
