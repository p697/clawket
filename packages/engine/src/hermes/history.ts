import type { ChatMessage } from '@clawket/agent-protocol';
import { hermesToolResultFailed } from '@clawket/bridge-runtime/engine';
import { isHermesSubAgent } from '@clawket/inbox';
import type { Row } from '../backend';
import { isJson, type Json } from '../store/files';

export const text = (value: unknown): string => typeof value === 'string' ? value : '';
const content = (value: unknown): string => Array.isArray(value)
  ? value.filter(isJson).map(part => text(part.text)).filter(Boolean).join('\n') : text(value);
const at = (value: unknown): number => typeof value === 'number' && Number.isFinite(value) ? Math.round(value * 1000) : 0;
const channels = new Set(['telegram', 'discord', 'slack', 'whatsapp', 'signal', 'matrix', 'wechat', 'feishu', 'email']);

export function rowOf(item: Json, aliases = new Map<string, string>()): { id: string; row: Row } | undefined {
  const id = text(item.id);
  if (!id) throw new Error('Incomplete Hermes catalog');
  const channel = text(item.source);
  if (item.hidden || isHermesSubAgent({ channel })) return;
  const root = text(item._lineage_root_id) || id;
  // A Bridge's current backing id is authoritative. A deleted or reset conversation can
  // still be in Hermes history and must not inherit the new conversation's rights.
  const alias = aliases.get(root) ?? aliases.get(id);
  if (!alias && (root.startsWith('clawket-hermes:') || id.startsWith('clawket-hermes:'))) return;
  const session = alias ?? root;
  const row: Row = {
    session, person: 'main', ...(session === 'main' && { main: true as const }),
    title: session === 'main' ? 'Hermes' : text(item.title) || text(item.preview), preview: text(item.preview), holding: {},
    at: at(item.last_active) || at(item.started_at),
    ...(item.archived ? { archived: true } : {}),
    ...(channel === 'cron' ? { job: true } : {}),
    ...(channels.has(channel) ? { via: { id: channel, name: channel } } : {}),
  };
  return { id, row };
}

export function historyOf(data: Json[]): ChatMessage[] {
  const tools = new Map<string, Json>();
  for (const m of data) if (m.role === 'tool' && typeof m.tool_call_id === 'string') tools.set(m.tool_call_id, m);
  const messages: ChatMessage[] = [];
  for (const m of data) {
    if (m.display_kind === 'hidden' || (m.role !== 'user' && m.role !== 'assistant')) continue;
    if (typeof m.id !== 'number' && typeof m.id !== 'string') throw new Error('Missing Hermes message id');
    const base = { id: 'h' + m.id, timestampMs: at(m.timestamp) || undefined };
    const shown = content(m.content);
    if (shown) messages.push({ ...base, role: m.role, text: shown });
    if (m.role !== 'assistant' || !Array.isArray(m.tool_calls)) continue;
    for (const call of m.tool_calls.filter(isJson)) {
      const callId = text(call.id), fn = call.function;
      if (!callId || !isJson(fn)) continue;
      const result = tools.get(callId);
      let input: unknown = fn.arguments;
      if (typeof input === 'string') {
        try { input = JSON.parse(input); } catch { /* Plain text stays plain. */ }
      }
      messages.push({
        ...base, id: base.id + ':' + callId, role: 'tool', text: '',
        tool: {
          callId, name: text(fn.name) || 'tool', input, output: content(result?.content),
          status: !result ? 'unknown' : hermesToolResultFailed(result.content) ? 'error' : 'success',
        },
      });
    }
  }
  return messages;
}
