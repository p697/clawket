// Small invented computers and a shell that remembers what it was told. Time stands still until a test moves it.
import type {
  Access, AskHost, Command, Conv, Echo, FromHost, Host, HostState, Item, Kept, KeptConv, Params, Result, Source, ToHost, Turn, UiHost,
} from '@clawket/inbox';
import { afterEach, beforeEach, vi } from 'vitest';
import { Store } from '../../src/store/store';
import type { Scene } from '../scripted/scenes';
import { type ScriptedSource, scriptedSource } from '../scripted/source';

export const NOON = Date.UTC(2026, 0, 5, 12);
const MINUTE = 60_000;
export const FULL: Access = { full: true, canAdd: true, rules: [] };

export const item = (key: string, more: Partial<Item> = {}): Item => ({
  key, agent: key.split(':')[0]!, title: key, place: { kind: 'none' }, at: NOON - MINUTE, pinned: false, unread: false,
  state: 'idle', line: `Line of ${key}`, mine: false, ...more,
});
export const turn = (id: string, more: Partial<Turn> = {}): Turn => ({ id, me: { text: `Question ${id}` }, reply: [{ id: `${id}r`, text: `Reply ${id}` }], ...more });
export const convOf = (row: Item, turns: Turn[] = [turn(`${row.key}/1`)], more: Partial<Conv> = {}): Conv =>
  ({ key: row.key, item: row, turns, asks: [], route: { how: 'send' }, queued: [], unsure: [], asOf: NOON, ...more });
export const hostOf = (more: Partial<Host> = {}): Host => ({
  name: 'Studio', version: '4.0.0', since: 0, onboarded: true, ready: true, can: { conv: true }, devices: [],
  agents: (['codex', 'claude-code'] as const).map((id) => ({
    id, name: id === 'codex' ? 'Codex' : 'Claude Code', note: '', state: 'ready', place: 'project', takes: { images: true, files: true }, may: [], models: 'each',
  })),
  ...more,
});

export function computer(
  id: string, rows: Item[], { kind = 'link', more = {}, host }: { kind?: Source['kind']; more?: Record<string, Partial<Conv>>; host?: Partial<Host> } = {},
): ScriptedSource {
  const scene: Scene = {
    host: hostOf(host), me: { id: 'here', owner: true, write: true }, items: rows, older: {}, answer: 'All done',
    convs: Object.fromEntries(rows.map((row) => [row.key, { ...convOf(row), ...more[row.key] }])),
  };
  return scriptedSource(scene, { id, kind, pace: 10 });
}

export interface Shell extends UiHost {
  sent: ToHost[];
  /** What it was told of one kind. */
  of<T extends ToHost['t']>(kind: T): Extract<ToHost, { t: T }>[];
  tell(message: FromHost): void;
  /** What it answers to `kept`. */
  convs: Map<string, KeptConv>;
}
const NOTHING: Kept = { v: 1, at: 0, lists: {}, drafts: {}, outbox: [], ui: {} };
export function shell(more: Partial<Omit<HostState, 'last'>> & { last?: Partial<Kept> } = {}): Shell {
  const listeners = new Set<(message: FromHost) => void>();
  const sent: ToHost[] = [];
  const convs = new Map<string, KeptConv>();
  const { last, ...rest } = more;
  const state = {
    kind: 'phone', access: FULL, prefs: {}, links: [], sources: [], ...rest, ...(last && { last: { ...NOTHING, ...last } }),
  } as HostState;
  return Object.assign(state, {
    sent, convs,
    of: <T extends ToHost['t']>(kind: T) => sent.filter((one): one is Extract<ToHost, { t: T }> => one.t === kind),
    send: (message: ToHost) => void sent.push(JSON.parse(JSON.stringify(message)) as ToHost),
    on(listener: (message: FromHost) => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    ask: (async (question: AskHost) => {
      if (question.t === 'kept') return convs.get(question.key) ?? null;
      if (question.t === 'pic') return { data: `part${question.at}`, more: question.at === 0 && question.id === 'large' };
      throw new Error(`Nobody answers ${question.t}`);
    }) as unknown as UiHost['ask'],
    tell: (message: FromHost) => listeners.forEach((listener) => listener(message)),
  });
}

export const pass = (ms = 0): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);

const running = new Set<Store>();
/** A page over these sources, a moment after its start. */
export async function page(sources: Source[], host = shell()): Promise<{ store: Store; host: Shell }> {
  const store = new Store(host, sources);
  running.add(store);
  await pass();
  return { store, host };
}
/** What the shell kept of a page, as the next one gets it. */
export function keptBy(host: Shell): Partial<Kept> {
  const drafts = Object.fromEntries(host.of('keep/draft').map(({ draft, key }) => [key, draft]).filter(([, draft]) => draft));
  const lists = Object.fromEntries(host.of('keep/list').map(({ list, source }) => [source, list]).filter(([, list]) => list));
  const written = host.of('keep/conv').at(-1);
  return { drafts, lists, outbox: host.of('keep/outbox').at(-1)?.outbox ?? [], ui: host.of('keep/ui').at(-1)?.ui ?? {}, ...(written?.conv && { conv: written.conv }) };
}

/** Clock and pages of one test file. */
export function useClock(): void {
  beforeEach(() => void vi.useFakeTimers({ now: NOON }));
  afterEach(() => {
    running.forEach((store) => store.stop());
    running.clear();
    vi.useRealTimers();
  });
}

/** The one conversation of `desk`. */
export const KEY = 'desk/codex:a';
export const desk = (more: Partial<Conv> = {}) => computer('desk', [item('codex:a')], { more: { 'codex:a': more } });
export const open = async (source: ScriptedSource, host = shell()) => {
  const made = await page([source], host);
  made.store.open(KEY);
  await pass();
  return made;
};
export const states = (store: Store) => (store.now().echoes[KEY] ?? []).map(({ state }) => state);
/** Texts of the user, in the conversation and beside it. What stands there twice was shown twice. */
export const texts = (store: Store): string[] => {
  const conv = store.now().convs[KEY]!;
  return [...conv.turns.map(({ me }) => me!.text), ...conv.queued.map(({ text }) => text), ...conv.unsure.map(({ text }) => text), ...(store.now().echoes[KEY] ?? []).map(({ text }) => text)];
};
export const sends = (source: ScriptedSource) => source.asked.filter((one) => one.startsWith('send'));
export const echo = (nonce: string, more: Partial<Echo> = {}): Echo => ({ nonce, key: KEY, text: `Text ${nonce}`, pics: [], at: NOON - 1_000, state: 'sending', ...more });
/** Answers one command by hand, and everything else as before. */
export function answers<C extends Command>(source: ScriptedSource, name: C, answer: (params: Params<C>) => Result<C> | Promise<Result<C>>): void {
  const { ask } = source;
  source.ask = (async (asked: Command, params: never) => {
    if (asked !== name) return ask(asked, params);
    source.asked.push(name);
    return answer(params);
  }) as typeof ask;
}
