import type { AgentAdapter, BackendKind, ChatMessage, PromptInput, QueueReceipt, SessionDescriptor, SessionUpdate } from '@clawket/agent-protocol';
import { innerKey, Refused, type Outgoing, type Params } from '@clawket/inbox';

import { flush, session } from '../../connection/__fixtures__/live-connections';
import { MAIN, pass, setUp, Told } from './sources';

export const T0 = 1_800_000_000_000;
export const BACKENDS: BackendKind[] = ['openclaw', 'hermes', 'local-model', 'pi', 'codex', 'claude-code', 'deepseek-harness'];
/** Sentences the Bridge writes: the first before it hands a message to the Agent, the second when a run is over. */
export const REFUSED = 'Claude Code did not start in this folder. If your Mac is asking whether it may access the folder, allow it on the computer, then send again.';
export const RUN_OVER = 'Task is no longer running';

export const nonce = (n: number): string => `nonce-of-message-${n}`;
export const said = (id: string, role: ChatMessage['role'], text: string, more: Partial<ChatMessage> = {}): ChatMessage => (
  { id, role, text, timestampMs: T0, ...more });
export const why = (asked: Promise<unknown>) => asked.then(() => null, (reason: unknown) => (reason as Refused).why);

/** What reached one computer, and how it answers the next request. Without an answer of its own it takes it. */
export class Computer extends Told {
  readonly prompts: { key: string; text: string; nonce: string; files: number; skill?: string }[] = [];
  readonly steers: { key: string; runId: string; text: string }[] = [];
  readonly queued: string[] = [];
  readonly stops: { key: string; runId?: string }[] = [];
  readonly quits: string[] = [];
  readonly misplaced: string[] = [];
  /** Everything else that changes something, as `what key more`. */
  readonly changes: string[] = [];
  /** For the next request that is counted here, in order. */
  next: Array<() => Promise<unknown>> = [];
  /** Nonces it says it has. */
  recorded = new Set<string>();
  private runs = 0;

  /** A conversation it has just made. */
  fresh(): SessionDescriptor {
    return session('alpha', {
      key: `new-${this.changes.length}`, kind: 'direct', title: '', updatedAt: Date.now(),
      allowedActions: { rename: true, reset: true, delete: true, pin: true, archive: true },
    });
  }

  private answer<T>(otherwise: () => T): Promise<T> {
    const answer = this.next.shift();
    return answer ? answer() as Promise<T> : Promise.resolve(otherwise());
  }

  attach(adapter: AgentAdapter, inUse: (one: AgentAdapter) => boolean): void {
    this.serve(inUse)(adapter);
    const seen = (what: string) => { if (!inUse(adapter)) this.misplaced.push(what); };
    const change = (what: string) => (key: string, more?: unknown) => {
      seen(what);
      this.changes.push([what, key, ...(more === undefined ? [] : [JSON.stringify(more)])].join(' '));
      return this.answer(() => undefined);
    };
    Object.assign(adapter, {
      createSession: (agentId: string, options: object) => {
        seen('create');
        this.changes.push(`create ${agentId} ${JSON.stringify(options)}`);
        return this.answer(() => this.fresh());
      },
      patchSession: change('rename'),
      archiveSession: change('archive'),
      deleteSession: change('delete'),
      resetSession: change('reset'),
      validatePrompt: undefined,
      prompt: (key: string, { attachments, idempotencyKey, skillId, text }: PromptInput) => {
        seen('prompt');
        this.prompts.push({ key, text, nonce: idempotencyKey!, files: attachments?.length ?? 0, ...(skillId ? { skill: skillId } : {}) });
        return this.answer(() => ({ runId: `run-${this.runs += 1}` }));
      },
      steer: (key: string, runId: string, text: string) => {
        seen('steer');
        this.steers.push({ key, runId, text });
        return this.answer(() => undefined);
      },
      queuePrompt: (_: string, __: string, id: string) => {
        seen('queuePrompt');
        this.queued.push(id);
        return this.answer((): QueueReceipt => ({ status: 'queued' }));
      },
      cancel: (key: string, runId?: string) => {
        seen('cancel');
        this.stops.push({ key, ...(runId ? { runId } : {}) });
        return this.answer(() => undefined);
      },
      releaseSessionHolder: (key: string) => {
        seen('releaseSessionHolder');
        this.quits.push(key);
        return this.answer(() => ({ released: true }));
      },
      getPromptStatus: async (_: string, id: string) => ({ status: this.recorded.has(id) ? 'recorded' : 'unknown' }),
    });
  }
}

export const lost = async (): Promise<never> => { throw new Error('Request timed out'); };
export const refusing = (sentence: string) => async (): Promise<never> => { throw new Error(sentence); };
/** An answer that comes when the test says so. */
export function later<T>() {
  let settle!: { resolve: (value: T) => void; reject: (reason: Error) => void };
  const answer = new Promise<T>((resolve, reject) => { settle = { resolve, reject }; });
  return { ...settle, answer: () => answer };
}

const nothing = () => undefined;
/** Every event with what it was told. */
export function reporter() {
  const events: [string, unknown][] = [];
  const report = new Proxy({}, { get: (_, name) => (value: unknown) => { events.push([String(name), value]); return nothing(); } });
  return { events, named: (name: string) => events.filter(([event]) => event === name).map(([, value]) => value), report: report as never };
}

/** One connection with a computer behind it, and its main conversation on screen. */
export async function writing(backend: BackendKind, { isOpen = true, rows, settings = {} }: {
  isOpen?: boolean;
  rows?: Partial<SessionDescriptor>;
  settings?: Parameters<typeof setUp>[1];
} = {}) {
  const computer = new Computer([], backend !== 'openclaw');
  const reports = reporter();
  const world = await setUp({ ids: ['alpha'], backends: { alpha: backend } }, { report: reports.report, ...settings });
  const adapter = world.adaptersOf('alpha')[0]!;
  computer.attach(adapter, (one) => world.coordinator.getAdapter('alpha') === one);
  if (rows) adapter.emitSessions([session('alpha', rows)]);
  await world.open('alpha');
  const key = innerKey(backend, MAIN);
  const source = world.source('alpha');
  if (isOpen) {
    source.view(key, 'user');
    await source.ask('conv', { key });
  }
  const send = (n: number, text = `message ${n}`, more: Partial<Params<'send'>> = {}) => source.ask('send', { key, text, nonce: nonce(n), ...more });
  const say = async (...updates: SessionUpdate[]) => {
    for (const update of updates) adapter.emitUpdate(update);
    await flush(200);
  };
  const conv = () => source.ask('conv', { key });
  return {
    ...world, adapter, computer, conv, key, reports, send, say, source,
    /** The history knows of it as well. */
    begins: (runId: string) => {
      computer.activeRun = { runId, text: '' };
      return say({ type: 'run_started', sessionKey: MAIN, runId });
    },
    ends: (runId: string, more: object = {}) => {
      computer.activeRun = undefined;
      return say({ type: 'run_finished', sessionKey: MAIN, runId, stopReason: 'end_turn', ...more } as SessionUpdate);
    },
    /** What waits, as the page sees it. */
    queue: async () => (await conv()).queued.map(({ held, nonce: id, state, text }) => ({ id, text, state, ...(held ? { held } : {}) })),
    /** The page goes on showing it. */
    wait: async (ms: number) => {
      for (let left = ms; left > 0; left -= 10_000) {
        await pass(Math.min(left, 10_000));
        if (isOpen) source.view(key);
      }
    },
    list: async (patch: Partial<SessionDescriptor>) => {
      adapter.emitSessions([session('alpha', patch)]);
      await flush(200);
    },
    done: async () => {
      expect(computer.misplaced).toEqual([]);
      await world.end();
    },
  };
}

export const picture: Outgoing = { name: 'cat.png', mime: 'image/png', data: 'aGk=' };
export { MAIN, pass };
