import {
  isSay, mayCross, type Answers, type AskHost, type Cancel, type Down,
  type FromHost, type HostState, type ToHost, type UiHost,
} from '@clawket/inbox';
import { NoAnswer } from './no-answer';

const WAITS_FOR_USER = new Set(['pick', 'folder', 'scan', 'share', 'poster', 'file', 'pro', 'push']);
const CHUNK = 80 * 1024;
const MAX_CHUNKS = 128;
type Send = (message: string) => void;
type Answer = Extract<FromHost, { t: 'answer' }>;
type Receiver = (message: FromHost) => void;

export interface PhoneWindow {
  ReactNativeWebView?: { postMessage: Send };
  __clawket?: Send;
  __clawketPart?: (id: string, index: number, total: number, part: string) => void;
}

/** The shell injects the parts of a large history in order. Keep at most one incomplete message. */
function join(receive: Send): NonNullable<PhoneWindow['__clawketPart']> {
  let current: { id: string; total: number; parts: string[] } | undefined;
  return (id, index, total, part) => {
    if (index === 0) current = { id, total, parts: [] };
    if (!current || current.id !== id || !id || typeof part !== 'string' ||
        part.length > CHUNK || current.parts.length !== index || current.total !== total ||
        !Number.isInteger(total) || total < 1 || total > MAX_CHUNKS) {
      current = undefined;
      return;
    }
    current.parts.push(part);
    if (current.parts.length === total) {
      const text = current.parts.join('');
      current = undefined;
      receive(text);
    }
  };
}

function update(state: HostState, message: FromHost) {
  switch (message.t) {
    case 'language': state.language = message.language; state.rtl = message.rtl; break;
    case 'look': state.look = message.look; break;
    case 'insets': state.insets = message.insets; break;
    case 'net': state.online = message.online; break;
    case 'access': state.access = message.access; break;
    case 'can': state.can = message.can; break;
    case 'sources': state.sources = message.sources; break;
    case 'links': state.links = message.links; break;
    case 'nested':
      state.nested = message.on || undefined;
      state.native = message.native;
      break;
    case 'open': state.open = message.open; break;
    case 'pref':
      if (message.value === undefined) delete state.prefs[message.name];
      else Object.defineProperty(state.prefs, message.name, {
        value: message.value, configurable: true, enumerable: true, writable: true,
      });
  }
}

/** One page, one run. A late reply of a dead page cannot answer a new ask with the same number. */
export function phoneHost(page: PhoneWindow, ui: string, kind: 'phone' | 'desktop' = 'phone'): Promise<UiHost> {
  return new Promise((ready) => {
    const waiting = new Map<string, (answer: Answer) => void>();
    const listeners = new Set<Receiver>();
    let state: HostState | undefined;
    let pending: Extract<Down, { t: 'boot/outbox' }> | undefined;
    let run = '';
    let next = 0;
    function post(message: ToHost | AskHost, ask?: string) {
      const json = JSON.stringify({ ...message, v: 1, run, ...(ask && { ask }) });
      if (!mayCross(json)) throw new NoAnswer('refused', { say: 'error.tooLarge' });
      if (!page.ReactNativeWebView) throw new NoAnswer('failed');
      page.ReactNativeWebView.postMessage(json);
    }
    function send(message: ToHost) {
      try { post(message); } catch { /* The page still needs to work if the shell goes away. */ }
    }
    function ask<K extends AskHost['t']>(m: Extract<AskHost, { t: K }>, cancel?: Cancel): Promise<Answers[K]> {
      return new Promise((resolve, reject) => {
        if (cancel?.aborted) return reject(new NoAnswer('cancelled'));
        const id = String(++next);
        let timer: ReturnType<typeof setTimeout> | undefined;
        const clear = () => {
          clearTimeout(timer);
          waiting.delete(id);
          (cancel as AbortSignal | undefined)?.removeEventListener?.('abort', abort);
        };
        const drop = (why: 'failed' | 'cancelled') => {
          if (!waiting.has(id)) return;
          clear();
          send({ t: 'drop', ask: id });
          reject(new NoAnswer(why));
        };
        const abort = () => drop('cancelled');
        waiting.set(id, (answer) => {
          clear();
          if (answer.ok) resolve(answer.r as Answers[K]);
          else reject(new NoAnswer(answer.code, isSay(answer.why) ? answer.why : undefined));
        });
        cancel?.addEventListener('abort', abort);
        if (!WAITS_FOR_USER.has(m.t)) timer = setTimeout(() => drop('failed'), m.t === 'source' || m.t === 'bytes' ? 60_000 : 30_000);
        try { post(m, id); } catch (error) {
          clear();
          reject(error instanceof NoAnswer ? error : new NoAnswer('failed'));
        }
      });
    }
    const receive = (json: string) => {
      let message: Down;
      try { message = JSON.parse(json) as Down; } catch { return; }
      if (!message || message.v !== 1 || typeof message.run !== 'string' || !message.run) return;
      if (message.t === 'boot/outbox') {
        if (!state && kind === 'phone' && typeof message.id === 'string' && message.id && Array.isArray(message.outbox)) pending = message;
        return;
      }
      if (message.t === 'boot') {
        if (state || message.kind !== kind || !Array.isArray(message.sources) || !Array.isArray(message.links)
            || !message.look || !message.insets || !message.can || !message.access || !message.prefs
            || typeof message.language !== 'string') return;
        // An interrupted transfer must never turn an existing queue into an empty one.
        // Keep saying hello until the two pieces of this attempt agree.
        if (message.outboxId !== undefined) {
          if (!message.last || !pending || pending.run !== message.run || pending.id !== message.outboxId) return;
          message.last.outbox = pending.outbox;
        }
        pending = undefined;
        clearTimeout(early);
        clearInterval(timer);
        run = message.run;
        state = message;
        ready(Object.assign(state, {
          send, ask,
          on(listener: Receiver) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
          },
        }));
      } else if (state && message.run === run) {
        if (message.t === 'answer') {
          if (typeof message.ok === 'boolean') waiting.get(message.ask)?.(message);
          return;
        }
        update(state, message);
        for (const listener of listeners) listener(message);
      }
    };
    page.__clawket = (json) => { if (typeof json === 'string' && mayCross(json)) receive(json); };
    page.__clawketPart = join(receive);
    const hello = () => send({ t: 'hello', ui });
    // Storage often finishes just after the first hello. Retry once early, then keep the usual pace.
    const early = setTimeout(hello, 65);
    const timer = setInterval(hello, 300);
    hello();
  });
}
