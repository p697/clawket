import {
  type Command, type Conv, type DownWhy, type Fate, type Item, type Live, type Params, Refused, type Result, type Source, type SourceEvent, type Turn,
  PERMISSION_MODE_ORDER, permissionModes, unknownOutcome,
} from '@clawket/inbox';
import { bytesOf } from './files';
import type { Scene } from './scenes';

const MARKS = {
  read: { unread: false }, put: { mine: false, unread: false, put: true }, back: { mine: true, put: undefined },
  pin: { pinned: true }, unpin: { pinned: false },
} satisfies Record<Params<'mark'>['what'], Partial<Item>>;

/** Rows that one answer to `list` holds. */
const PAGE = 25;

/** A promise and the way to settle it. */
function gate(): { opened: Promise<void>; open: () => void } {
  let open = () => {};
  const opened = new Promise<void>((done) => (open = done));
  return { opened, open };
}

export interface ScriptedSource extends Source {
  /** Sends any event, for what a scene cannot say. */
  tell(event: SourceEvent): void;
  /** Every command so far, with the key it named. A conversation that was read ahead is `ahead <key>`. */
  readonly asked: string[];
  /** The conversation it was last told to be on screen. */
  readonly viewed?: string;
  /** Every time it was told that the user has opened one. */
  readonly opened: string[];
  /** What it has of one conversation. */
  read(key: string): Conv;
  /** The connection ends. What was asked before is cut off, though it was carried out. */
  fall(why?: DownWhy): void;
  /** It is back, and says hello again. */
  rise(): void;
  /** Answers wait until the function it returns is called. The commands themselves are carried out at once. */
  hold(): () => void;
  /**
   * The connection is bad until the next `rise`. `answers`: commands are carried out, and nothing of that arrives.
   * `commands`: they never get there.
   */
  lose(what: 'answers' | 'commands'): void;
}

/**
 * A computer that lives in the page. It keeps the promises of `Source` over one scene, and answers a
 * message in steps of `pace` milliseconds. No command reaches anything real.
 */
export function scriptedSource(
  scene: Scene,
  { id = 'desk', kind = 'link', pace = 300 }: { id?: string; kind?: Source['kind']; pace?: number } = {},
): ScriptedSource {
  const { host, me } = scene;
  const before = [...(scene.before ?? [])];
  /** So many of them the page has. */
  let listed = 0;
  const items = new Map(scene.items.map((item) => [item.key, item]));
  const convs = new Map(Object.entries(scene.convs));
  const listeners = new Set<(event: SourceEvent) => void>();
  const permissions = new Map<string, string>();
  const running = new Map<string, symbol>();
  const asked: string[] = [];
  /** What became of every nonce, as an engine remembers it for a day. */
  const fates = new Map<string, Fate>();
  let isUp = true;
  let losing: 'answers' | 'commands' | undefined;
  let viewed: string | undefined;
  const opened: string[] = [];
  let held: Promise<void> | undefined;
  let cut = gate();
  const tell = (event: SourceEvent) => listeners.forEach((listener) => listener(event));
  const pause = () => new Promise((done) => setTimeout(done, pace));

  /** What happens on the computer, as far as anyone hears of it. */
  const say = (event: SourceEvent) => isUp && !losing && tell(event);

  const amend = (key: string, part: Partial<Item>) => {
    const early = before.findIndex((old) => old.key === key);
    const item = { ...(before[early] ?? items.get(key)!), ...part };
    if (early < 0) items.set(key, item);
    else before[early] = item;
    const conv = convs.get(key);
    if (conv) convs.set(key, { ...conv, item });
    // A connection says nothing of a row that it has not listed.
    if (early < listed) say({ t: 'item', item });
  };
  const show = (key: string, part: Partial<Conv>) => {
    const conv = { ...convs.get(key)!, ...part, asOf: Date.now() };
    convs.set(key, conv);
    say({ t: 'conv', conv });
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
    say({ t: 'done', key, state, line });
  };

  /** What a working Agent looks like: a step, the text as it grows, and the finished turn. */
  async function work(key: string, turn: Turn): Promise<void> {
    const answer = typeof scene.answer === 'string' ? scene.answer : scene.answer(known(key).item, turn.me?.text ?? '');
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
      say({ t: 'live', key, live });
    }
    await pause();
    if (running.get(key) !== run) return;
    end(key, { ...turn, reply: [{ id: `${turn.id}r`, text: answer, at: Date.now() }] }, 'done');
  }

  /** Runs a message once, however often it comes. */
  const once = (nonce: string, run: () => { key?: string }): { key?: string; to: 'sent' } => {
    const known = fates.get(nonce);
    if (known?.state === 'closed') throw new Refused({ say: 'error.handled' });
    if (!known) fates.set(nonce, { state: 'done', to: 'sent', ...run() });
    const { key: made } = fates.get(nonce)!;
    return { to: 'sent', ...(made && { key: made }) };
  };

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
      return once(nonce, () => {
        if (running.has(key)) throw new Refused({ say: 'error.busy', with: { agent: item.agent } });
        void work(key, { id: `run/${nonce}`, me: { text, at: Date.now(), nonce }, reply: [] });
        return {};
      });
    },
    projects() {
      const seen = new Set<string>();
      return [...items.values()].flatMap(({ place, at }) => {
        if (place.kind !== 'project' || seen.has(place.id)) return [];
        seen.add(place.id);
        return [{ ...place, path: `/projects/${place.id}`, at }];
      });
    },
    models({ agent }) {
      const name = host.agents.find((seat) => seat.id === agent)?.name;
      return {
        now: { model: 'everyday', speed: 'standard' },
        models: [
          { id: 'everyday', name: typeof name === 'string' ? name : agent, about: { say: 'model.everyday' },
            levels: [{ id: 'low' }, { id: 'medium' }, { id: 'high' }], level: 'medium',
            speeds: [{ id: 'fast', times: 2, more: true }] },
          { id: 'quick', name: 'Quick', about: { say: 'model.quickest' }, levels: [], speeds: [] },
        ],
      };
    },
    create({ agent, nonce, text, place }) {
      return once(nonce, () => {
        const key = `${agent}:${nonce}`;
        const item: Item = {
          key, agent, place: [...items.values()].find((row) => row.place.kind !== 'none' && row.place.id === place)?.place ?? { kind: 'none' }, state: 'run', title: text, line: '', at: Date.now(), pinned: false, unread: false, mine: false,
        };
        items.set(key, item);
        convs.set(key, { key, item, turns: [], asks: [], route: { how: 'send' }, queued: [], unsure: [], asOf: Date.now() });
        void work(key, { id: `run/${nonce}`, me: { text, at: Date.now(), nonce }, reply: [] });
        return { key };
      });
    },
    fate: ({ nonces }) => Object.fromEntries(nonces.map((nonce) => [nonce, fates.get(nonce) ?? { state: 'unknown' }])),
    // Every word stands in the title or in what somebody said, which a list does not show.
    find({ text, key }) {
      if (key) {
        const item = items.get(key);
        if (!item) return { hits: [] };
        const hits = [...(scene.older[key] ?? []), ...(convs.get(key)?.turns ?? [])].flatMap(({ id, me, reply }) => {
          const line = [me?.text ?? '', ...reply.map((one) => one.text)].find((word) => word.toLowerCase().includes(text.toLowerCase()));
          return line === undefined ? [] : [{ item, turn: id, text: line }];
        });
        return { hits: hits.reverse() };
      }
      const hits = [...before, ...items.values()].flatMap((item) => {
        const said = convs.get(item.key)?.turns.flatMap(({ me: mine, reply }) => [mine?.text ?? '', ...reply.map((one) => one.text)]) ?? [];
        const line = [String(item.title), ...said].find((one) => one.toLowerCase().includes(text.toLowerCase()));
        return line === undefined ? [] : [{ item, text: line }];
      });
      return { hits };
    },
    list({ cursor = '0', of }) {
      const from = Number(cursor);
      const rows = of === 'archived' ? [...items.values(), ...before].filter((item) => item.archived) : before;
      const page = rows.slice(from, from + PAGE);
      if (of !== 'archived') listed = Math.max(listed, from + page.length);
      return { items: page, asOf: Date.now(), ...(from + PAGE < rows.length && { cursor: String(from + PAGE) }) };
    },
    permissions({ key, mode }) {
      const { agent } = known(key).item;
      if (!host.can.permissions || !host.agents.some(({ id, modes }) => id === agent && modes) ||
        (mode !== undefined && !PERMISSION_MODE_ORDER.some(id => id === mode))) throw new Refused({ say: 'error.unsupported' });
      if (mode) permissions.set(key, mode);
      return permissionModes({ available: true, availableModes: PERMISSION_MODE_ORDER, mode: permissions.get(key) ?? 'workspace' });
    },
    quota: () => ({}),
    rename({ key, title }) {
      amend(key, { title });
      return {};
    },
    archive({ key, on }) {
      amend(key, { archived: on || undefined });
      return {};
    },
    official: () => ({ app: 'Claude' }),
    forget({ nonce }) {
      fates.set(nonce, { state: 'closed' });
      return {};
    },
    stop({ key }) {
      const turn = known(key).turns.at(-1);
      if (known(key).live && turn) end(key, { ...turn, note: { say: 'note.stopped' } }, 'idle');
      return {};
    },
    answer({ key, id: ask }) {
      const asks = known(key).asks.filter((one) => one.id !== ask);
      if (asks.length !== known(key).asks.length && !asks.length) {
        amend(key, { state: 'done', mine: false, unread: false, line: '' });
      }
      show(key, { asks });
      return {};
    },
  };

  const rise = () => {
    isUp = true;
    losing = undefined;
    listed = 0;
    tell({ t: 'up', way: 'here' });
    tell({ t: 'hello', host, me, items: [...items.values()], asOf: Date.now(), ...(before.length && { more: true }) });
  };

  return {
    id,
    kind,
    start: () => queueMicrotask(rise),
    stop: () => running.clear(),
    front() {},
    view(key, isNews) {
      viewed = key;
      if (key !== undefined && isNews) opened.push(key);
    },
    async ask<C extends Command>(name: C, params: Params<C>): Promise<Result<C>> {
      asked.push('key' in params ? `${'ahead' in params ? 'ahead' : name} ${params.key}` : name);
      const run = commands[name] as ((params: Params<C>) => Result<C>) | undefined;
      if (!run) throw new Refused({ say: 'error.unsupported' });
      if (!isUp) throw new Refused({ say: 'error.offline' });
      const lost = cut.opened.then(() => unknownOutcome(name));
      lost.catch(() => undefined);
      // It takes a moment to get there.
      await undefined;
      if (losing === 'commands') return lost;
      const result = run(params);
      if (losing) return lost;
      return held ? Promise.race([held.then(() => result), lost]) : result;
    },
    bytes: bytesOf,
    on(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    tell,
    asked,
    opened,
    get viewed() {
      return viewed;
    },
    read: known,
    fall(why = 'away') {
      isUp = false;
      cut.open();
      cut = gate();
      tell({ t: 'down', why });
    },
    rise,
    hold() {
      const { opened, open } = gate();
      held = opened;
      return () => {
        held = undefined;
        open();
      };
    },
    lose: (what) => void (losing = what),
  };
}
