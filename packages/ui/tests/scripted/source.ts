import { type Command, type Conv, type Item, type Live, type Params, Refused, type Result, type Source, type SourceEvent, type Turn } from '@clawket/inbox';
import { bytesOf } from './files';
import type { Scene } from './scenes';

const MARKS = {
  read: { unread: false }, put: { mine: false, unread: false, put: true }, back: { mine: true, put: undefined },
  pin: { pinned: true }, unpin: { pinned: false },
} satisfies Record<Params<'mark'>['what'], Partial<Item>>;

export interface ScriptedSource extends Source {
  /** Sends any event, for what a scene cannot say. */
  tell(event: SourceEvent): void;
  /** Every command so far, with the key it named. */
  readonly asked: string[];
}

/**
 * A computer that lives in the page. It keeps the promises of `Source` over one scene, and answers a
 * message in steps of `pace` milliseconds. No command reaches anything real.
 */
export function scriptedSource(
  scene: Scene,
  { id = 'desk', kind = 'link', pace = 300 }: { id?: string; kind?: Source['kind']; pace?: number } = {},
): ScriptedSource {
  const { host, me, answer } = scene;
  const items = new Map(scene.items.map((item) => [item.key, item]));
  const convs = new Map(Object.entries(scene.convs));
  const listeners = new Set<(event: SourceEvent) => void>();
  const running = new Map<string, symbol>();
  const asked: string[] = [];
  const tell = (event: SourceEvent) => listeners.forEach((listener) => listener(event));
  const pause = () => new Promise((done) => setTimeout(done, pace));

  const amend = (key: string, part: Partial<Item>) => {
    const item = { ...items.get(key)!, ...part };
    items.set(key, item);
    const conv = convs.get(key);
    if (conv) convs.set(key, { ...conv, item });
    tell({ t: 'item', item });
  };
  const show = (key: string, part: Partial<Conv>) => {
    const conv = { ...convs.get(key)!, ...part, asOf: Date.now() };
    convs.set(key, conv);
    tell({ t: 'conv', conv });
  };
  const known = (key: string): Conv => {
    const conv = convs.get(key);
    if (!conv) throw new Refused({ say: 'error.other' });
    return conv;
  };
  const end = (key: string, turn: Turn, state: Item['state']) => {
    running.delete(key);
    const line = turn.reply.at(-1)?.text ?? '';
    amend(key, { state, at: Date.now(), ...(line && { line }) });
    show(key, { live: undefined, turns: [...known(key).turns.filter((old) => old.id !== turn.id), turn] });
    tell({ t: 'done', key, state, line });
  };

  /** What a working Agent looks like: a step, the text as it grows, and the finished turn. */
  async function work(key: string, turn: Turn): Promise<void> {
    const run = Symbol(key);
    running.set(key, run);
    let live: Live = { runId: turn.id, text: '', startedAt: Date.now(), steps: 1, said: [], doing: { say: 'doing.read' } };
    amend(key, { state: 'run', mine: false, unread: false });
    show(key, { live, turns: [...known(key).turns, turn] });
    for (let written = 0; written < answer.length;) {
      await pause();
      if (running.get(key) !== run) return;
      written += 24;
      live = { ...live, text: answer.slice(0, written) };
      convs.set(key, { ...known(key), live });
      tell({ t: 'live', key, live });
    }
    await pause();
    if (running.get(key) !== run) return;
    end(key, { ...turn, reply: [{ id: `${turn.id}r`, text: answer, at: Date.now() }] }, 'done');
  }

  const commands: { [C in Command]?: (params: Params<C>) => Result<C> } = {
    conv({ key, cursor }) {
      const conv = known(key);
      return cursor ? { ...conv, turns: scene.older[key] ?? [], cursor: undefined, live: undefined } : conv;
    },
    mark({ key, what }) {
      known(key);
      amend(key, MARKS[what]);
      return {};
    },
    send({ key, text, nonce }) {
      const { item } = known(key);
      if (running.has(key)) throw new Refused({ say: 'error.busy', with: { agent: item.agent } });
      void work(key, { id: `run/${nonce}`, me: { text, at: Date.now(), nonce }, reply: [] });
      return { to: 'sent' };
    },
    stop({ key }) {
      const turn = known(key).turns.at(-1);
      if (known(key).live && turn) end(key, { ...turn, note: { say: 'note.stopped' } }, 'idle');
      return {};
    },
    answer({ key, id: ask }) {
      show(key, { asks: known(key).asks.filter((one) => one.id !== ask) });
      return {};
    },
  };

  return {
    id,
    kind,
    start: () => queueMicrotask(() => {
      tell({ t: 'up', way: 'here' });
      tell({ t: 'hello', host, me, items: [...items.values()], asOf: Date.now() });
    }),
    stop: () => running.clear(),
    front() {},
    view() {},
    async ask<C extends Command>(name: C, params: Params<C>): Promise<Result<C>> {
      asked.push('key' in params ? `${name} ${params.key}` : name);
      const run = commands[name] as ((params: Params<C>) => Result<C>) | undefined;
      if (!run) throw new Refused({ say: 'error.unsupported' });
      return run(params);
    },
    bytes: bytesOf,
    on(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    tell,
    asked,
  };
}
