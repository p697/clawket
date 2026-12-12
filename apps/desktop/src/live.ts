import type { ChatMessage, SessionUpdate } from '@clawket/agent-protocol';
import { object, str } from './conversations';
import { identity, type History } from './model';

type Run = {
  id: string;
  time: number;
  tools: Map<string, ChatMessage>;
  reply: string;
  finished: boolean;
  comment: string;
};

// Transient gaps only. Never use an event to authorize a write or a decision.
export class Live {
  private recent = new Map<string, Run>();
  observe(id: string, frame: unknown) {
    const update = object(frame).payload as SessionUpdate | undefined;
    if (
      !update ||
      typeof update !== 'object' ||
      !('sessionKey' in update) ||
      !update.sessionKey ||
      !('runId' in update) ||
      !update.runId
    )
      return;
    const scope = identity({ id, key: update.sessionKey });
    let run = this.recent.get(scope);
    if (update.type === 'run_started') {
      if (run?.id === update.runId) return;
      this.recent.delete(scope);
      if (this.recent.size >= 24) this.recent.delete(this.recent.keys().next().value!);
      this.recent.set(scope, {
        id: update.runId,
        time: Date.now(),
        reply: '',
        finished: false,
        tools: new Map(),
        comment: '',
      });
      return;
    }
    if (!run || run.id !== update.runId || run.finished) return;
    run.time = Date.now();
    if (update.type === 'agent_message_chunk')
      run.reply = ((update.textMode === 'snapshot' ? '' : run.reply) + str(update.text)).slice(-128000);
    if (update.type === 'agent_commentary_chunk') run.comment = str(update.text).slice(-4096);
    if (update.type === 'tool_call') {
      if (run.tools.size >= 32) run.tools.delete(run.tools.keys().next().value!);
      run.tools.set(update.toolCallId, {
        id: 'activity-' + update.toolCallId,
        role: 'tool',
        text: '',
        tool: {
          name: str(update.title),
          status: update.status ?? 'running',
          callId: update.toolCallId,
          input: clip(update.rawInput),
        },
      });
    }
    if (update.type === 'tool_call_update') {
      const item = run.tools.get(update.toolCallId);
      if (item?.tool) {
        item.tool.status = update.status;
        item.tool.output = clip(update.rawOutput);
      }
    }
    if (update.type === 'run_finished') {
      run.finished = true;
      run.comment = '';
      if (update.stopReason !== 'end_turn') run.reply = '';
      else if (update.message) run.reply = str(update.message.content);
      for (const row of run.tools.values()) if (row.tool?.status === 'running') row.tool.status = 'unknown';
    }
  }
  merge(scope: string, h: History) {
    const run = this.recent.get(scope);
    if (!run) return;
    if (Date.now() - run.time > 90000 || (h.run && h.run.runId !== run.id)) {
      this.recent.delete(scope);
      return;
    }
    if (h.run?.runId !== run.id && (!run.finished || h.messages.length)) return;
    if (h.run && run.reply.startsWith(h.run.text)) h.run.text = run.reply;
    const known = new Set(h.messages.map((m) => m.tool?.callId));
    for (const [id, tool] of run.tools) if (!known.has(id)) h.messages.push(tool);
    if (run.comment) h.messages.push({ role: 'system', text: run.comment, id: 'comment-' + run.id });
    if (run.finished && run.reply) h.messages.push({ role: 'assistant', text: run.reply, id: 'reply-' + run.id });
  }
}
function clip(value: unknown) {
  if (value === undefined) return;
  return (typeof value === 'string' ? value : JSON.stringify(value)).slice(0, 8192);
}
