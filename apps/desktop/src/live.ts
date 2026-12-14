import type { ChatMessage, SessionUpdate } from '@clawket/agent-protocol';
import { object, str } from './conversations';
import { fromConnection, identity, type History } from './model';

// Gateway chat events use payload.state. Keep token traffic cheap, but
// retire a cached active flag immediately when the terminal event arrives.
export function changesCatalog(event: unknown) {
  const frame = object(event);
  const { state, type } = object(frame.payload);
  if (frame.event === 'chat' && (state === 'final' || state === 'error' || state === 'aborted')) return true;
  return (
    type === 'session_info_update' ||
    type === 'run_finished' ||
    type === 'question_requested' ||
    type === 'question_resolved'
  );
}

type Run = {
  id: string;
  generation: number;
  transcript?: string;
  time: number;
  tools: Map<string, ChatMessage>;
  reply: string;
  finished: boolean;
  comment: string;
  thought: string;
};

// Transient gaps only. Never use an event to authorize a write or a decision.
export class Live {
  private recent = new Map<string, Run>();
  private sequence = 0;
  generation(scope: string) {
    return this.recent.get(scope)?.generation ?? 0;
  }
  forget(id?: string) {
    for (const scope of this.recent.keys()) if (fromConnection(scope, id)) this.recent.delete(scope);
  }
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
        generation: ++this.sequence,
        time: Date.now(),
        reply: '',
        finished: false,
        tools: new Map(),
        comment: '',
        thought: '',
      });
      return;
    }
    if (!run || run.id !== update.runId || run.finished) return;
    run.time = Date.now();
    if (update.type === 'agent_message_chunk')
      run.reply = ((update.textMode === 'snapshot' ? '' : run.reply) + str(update.text)).slice(-128000);
    if (update.type === 'agent_commentary_chunk') run.comment = str(update.text).slice(-4096);
    // Only the latest thinking is shown, as a line in the live bar.
    if (update.type === 'agent_thought_chunk') run.thought = (run.thought + str(update.text)).slice(-4096);
    if (update.type === 'tool_call') {
      if (run.tools.size >= 32) run.tools.delete(run.tools.keys().next().value!);
      const started = typeof update.startedAtMs === 'number' ? update.startedAtMs : Date.now();
      run.tools.set(update.toolCallId, {
        id: 'activity-' + update.toolCallId,
        role: 'tool',
        text: '',
        timestampMs: started,
        tool: {
          startedAtMs: started,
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
        if (update.status !== 'running') {
          item.tool.finishedAtMs = typeof update.finishedAtMs === 'number' ? update.finishedAtMs : Date.now();
          if (typeof update.durationMs === 'number') item.tool.durationMs = update.durationMs;
        }
      }
    }
    if (update.type === 'run_finished') {
      run.generation = ++this.sequence;
      run.finished = true;
      run.comment = '';
      run.thought = '';
      if (update.stopReason !== 'end_turn') run.reply = '';
      else if (update.message) run.reply = str(update.message.content);
      for (const row of run.tools.values()) if (row.tool?.status === 'running') row.tool.status = 'unknown';
    }
  }
  merge(scope: string, h: History) {
    const run = this.recent.get(scope);
    if (!run) return;
    if (Date.now() - run.time > 90000) {
      this.recent.delete(scope);
      return;
    }
    // A delayed snapshot is not evidence that a newer stream has ended.
    if (h.run && h.run.runId !== run.id) return;
    if (run.transcript && run.transcript !== h.transcript) return;
    if (h.run) run.transcript = h.transcript;
    if (run.finished) {
      if (h.run) delete h.run;
      if (h.messages.length || h.transcript !== run.transcript) return;
    } else if (!h.run) return;
    if (h.run && run.reply.startsWith(h.run.text)) h.run.text = run.reply;
    if (h.run && run.thought) h.run.thought = run.thought;
    const persisted = h.messages.length;
    const known = new Set(h.messages.map((m) => m.tool?.callId));
    for (const [id, tool] of run.tools) if (!known.has(id)) h.messages.push(tool);
    if (run.comment) h.messages.push({ role: 'system', text: run.comment, id: 'comment-' + run.id });
    if (run.finished && run.reply)
      h.messages.push({ role: 'assistant', text: run.reply, id: 'reply-' + run.id });
    if (h.messages.length > persisted) h.persistedCount ??= persisted;
  }
}
function clip(value: unknown) {
  if (value === undefined) return;
  return (typeof value === 'string' ? value : JSON.stringify(value)).slice(0, 8192);
}
