import { Refused, type Ask, type Field } from '@clawket/inbox';
import { PiRpc } from '@clawket/bridge-runtime/engine';
import type { Backend, BackendEvent } from '../backend';
import { isJson, type Json } from '../store/files';

type Question = { native: string; field: Field; timer?: ReturnType<typeof setTimeout> };
type Tell = (event: BackendEvent) => void;

/** One RPC conversation. Only an extension's actual question can be answered. */
export class PiTurn {
  private text = '';
  private stopping?: 'cancelled' | 'error';
  private waiting = new Map<string, Question>();
  began = false;
  ended = false;
  constructor(
    readonly rpc: PiRpc,
    readonly sessionKey: string,
    readonly runId: string,
    private readonly tell: Tell,
    private readonly close: () => void,
  ) {
    rpc.on('event', this.receive);
  }

  private readonly receive = (event: unknown): void => {
    if (this.ended || !isJson(event)) return;
    const { sessionKey, runId } = this;
    const at = { sessionKey, runId };
    const message = isJson(event.message) ? event.message : {};
    const part = isJson(event.assistantMessageEvent) ? event.assistantMessageEvent : {};
    const toolCallId = typeof event.toolCallId === 'string' ? event.toolCallId : '';
    switch (event.type) {
      case 'agent_start': this.began = true; break;
      case 'message_start': if (message.role === 'assistant') this.text = ''; break;
      case 'message_update':
        if (part.type !== 'text_delta' || typeof part.delta !== 'string') return;
        this.text += part.delta;
        this.tell({ type: 'agent_message_chunk', ...at, text: part.delta, textMode: 'delta' });
        break;
      case 'message_end':
        if (message.role === 'assistant') {
          if (message.stopReason === 'aborted') this.stopping = 'cancelled';
          if (message.stopReason === 'error') this.stopping = 'error';
        }
        break;
      case 'tool_execution_start':
        if (toolCallId && typeof event.toolName === 'string') {
          this.tell({ type: 'tool_call', ...at, toolCallId, title: event.toolName, rawInput: event.args });
        }
        break;
      case 'tool_execution_end':
        if (toolCallId) this.tell({ type: 'tool_call_update', ...at, toolCallId, status: event.isError ? 'error' : 'success' });
        break;
      case 'extension_ui_request': this.ask(event); break;
      case 'agent_settled': this.finish(); break;
    }
  };

  private ask(event: Json): void {
    const { id: native, method, title, message, timeout, options } = event;
    if (typeof native !== 'string' || !native || typeof method !== 'string') return;
    if (!['confirm', 'select', 'input', 'editor'].includes(method)) return;
    const id = 'pi:' + this.runId + ':' + native;
    if (this.waiting.has(id)) return;
    const kind = method === 'confirm' ? 'yesno' : method === 'select' ? 'choice' : method === 'editor' ? 'long' : 'text';
    const labels = Array.isArray(options) ? options.filter((entry): entry is string => typeof entry === 'string') : [];
    if (this.waiting.size >= 32 || (kind === 'choice' && (!labels.length || labels.length > 100))) {
      this.rpc.send({ type: 'extension_ui_response', id: native, cancelled: true });
      return;
    }
    const field: Field = {
      id: 'q', kind, title: [title, message].filter(v => typeof v === 'string').join('\n\n') || { say: 'ask.choose' },
      options: kind === 'yesno' ? [{ id: 'yes', label: { say: 'ask.yes' } }, { id: 'no', label: { say: 'ask.no' } }]
        : kind === 'choice' ? labels.map((label, i) => ({ id: String(i), label })) : [],
      custom: kind === 'text' || kind === 'long',
      ...(typeof event.prefill === 'string' ? { prefill: event.prefill } : {}),
    };
    const ask: Ask = { id, type: 'question', fields: [field] };
    const waiting: Question = { field, native };
    if (typeof timeout === 'number' && timeout > 0 && timeout < 2 ** 31) {
      ask.until = Date.now() + timeout;
      waiting.timer = setTimeout(() => this.settle(id), timeout).unref();
    }
    this.waiting.set(id, waiting);
    this.tell({ type: 'asked', sessionKey: this.sessionKey, ask });
  }

  private settle(id: string): void {
    const q = this.waiting.get(id);
    if (!q) return;
    clearTimeout(q.timer);
    this.waiting.delete(id);
    this.tell({ type: 'settled', askId: id });
  }

  answer(id: string, { answers, dismiss }: Parameters<Backend['answer']>[2]): void {
    const asked = this.waiting.get(id);
    if (!asked) throw new Refused({ say: 'error.handled' });
    const { field, native } = asked;
    const answer = answers?.q?.[0];
    const option = field.options.find(o => o.id === answer);
    if (!dismiss && (typeof answer !== 'string' || (!field.custom && !option))) throw new Refused({ say: 'error.unsupported' });
    const result = dismiss ? { cancelled: true } : field.kind === 'yesno' ? { confirmed: answer === 'yes' } : { value: option?.label ?? answer };
    this.rpc.send({ type: 'extension_ui_response', id: native, ...result });
    this.settle(id);
  }

  async interrupt(): Promise<void> {
    this.stopping = 'cancelled';
    await this.rpc.request('abort');
  }

  finish(reason: 'cancelled' | 'error' | 'end_turn' = this.stopping ?? 'end_turn'): void {
    if (this.ended) return;
    this.ended = true;
    this.rpc.off('event', this.receive);
    for (const id of this.waiting.keys()) this.settle(id);
    this.close();
    this.tell({
      type: 'run_finished', sessionKey: this.sessionKey, runId: this.runId, stopReason: reason,
      ...(this.text ? { message: { role: 'assistant', content: this.text } } : {}),
    });
  }
}
