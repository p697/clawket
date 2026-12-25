// The page's own state over the real hub, while lines break, answers get lost, pages start anew and engines end.
// Neither package may import the other, so what only shows between the two is tested here.
import { Refused, type Item, type Source, type SourceEvent } from '@clawket/inbox';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Gate } from '../../packages/engine/src/gate';
import { FakeBackend, FakeRecords } from '../../packages/engine/test/fake-backend';
import { OWNER, startHub, type FakeHub } from '../../packages/engine/test/fake-hub';
import { Store } from '../../packages/ui/src/store/store';
import { keptBy, shell, type Shell } from '../../packages/ui/tests/store/bench';

beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'Date'] }));
afterEach(() => void vi.useRealTimers());

/** Lets time pass, and what the hub does with real files in between. */
async function pass(ms: number): Promise<void> {
  for (let at = 0; at < ms; at += 50) {
    await vi.advanceTimersByTimeAsync(Math.min(50, ms - at));
    for (let turn = 0; turn < 10; turn += 1) await new Promise((resolve) => setImmediate(resolve));
  }
}

/** The way of a window to the hub, which can break, and can lose the answer to what was carried out. */
class Line implements Source {
  readonly id = 'desk';
  readonly kind = 'link';
  losesAnswers = false;
  private gate?: Gate;
  private readonly listeners = new Set<(event: SourceEvent) => void>();
  private readonly owed = new Set<() => void>();

  constructor(private readonly fake: FakeHub) {}

  get isUp(): boolean {
    return this.gate !== undefined;
  }
  start(): void {
    if (this.gate) return;
    this.tell({ t: 'up', way: 'near' });
    this.gate = this.fake.gate(OWNER, (event) => this.tell(structuredClone(event)));
    this.gate.open();
  }
  stop(): void {
    this.gate?.close();
    this.gate = undefined;
  }
  cut(): void {
    this.stop();
    for (const lose of this.owed) lose();
    this.tell({ t: 'down', why: 'net' });
  }
  front(on: boolean): void {
    this.gate?.front(on);
  }
  view(key?: string): void {
    this.gate?.view(key);
  }
  ask: Source['ask'] = async (name, params) => {
    if (!this.gate) throw new Refused({ say: 'error.offline' });
    const answer = await this.gate.request(name, params);
    if (this.losesAnswers || !this.gate) await new Promise<never>((_, reject) => {
      const lose = () => { this.owed.delete(lose); reject(new Refused({ say: 'error.uncertain' })); };
      this.owed.add(lose);
      setTimeout(lose, this.gate ? 30_000 : 0);
    });
    if (!answer.ok) throw new Refused(answer.error as Refused['why']);
    return structuredClone(answer.json) as never;
  };
  bytes = (): Promise<never> => Promise.reject(new Refused({ say: 'file.gone' }));
  on(listener: (event: SourceEvent) => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }
  private tell(event: SourceEvent): void {
    for (const listener of this.listeners) listener(event);
  }
}

const brief = ({ key, line, mine, state, title }: Item): string => [key, title, state, mine, JSON.stringify(line)].join(' | ');
const rowsOf = (store: Store): string[] => store.now().rows.map(({ item }) => brief({ ...item, key: item.key.replace('desk/', '') })).sort();
/** What a window sees that starts now. */
async function truth(fake: FakeHub): Promise<string[]> {
  const page = fake.page();
  await pass(3_000);
  page.gate.close();
  return [...page.of('hello'), ...page.of('items')].at(-1)!.items.filter(({ archived, mine, parent }) => (!archived && !parent) || mine).map(brief).sort();
}
/** Every text of the user that the page shows for a conversation. What stands there twice was shown twice. */
function shown(store: Store, key: string): string[] {
  const { convs, echoes } = store.now();
  const conv = convs[key];
  return [...(conv ? [...conv.turns.map(({ me }) => me), ...conv.queued, ...conv.unsure] : []), ...(echoes[key] ?? [])].flatMap((one) => (one?.text ? [one.text] : []));
}

/** Always the same numbers for the same seed. */
const random = (seed: number) => () => {
  seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
  return seed / 2 ** 32;
};
/** Nothing has to be lost by it: that is what the page and the hub promise. */
const DEEDS = [
  'send', 'send', 'send', 'cut', 'rise', 'rise', 'lose', 'begin', 'finish', 'finish', 'open', 'wait', 'wait', 'page', 'long', 'edit', 'edit', 'again', 'again', 'create', 'source', 'engine',
] as const;
const SESSIONS = ['a', 'b'] as const;
const STEPS = 40;
/** More of them take longer and are for whoever changes one of the two: `SEEDS=1-200`. */
const [FIRST, LAST] = (process.env.SEEDS ?? '1-12').split('-').map(Number) as [number, number];
const seeds = Array.from({ length: LAST - FIRST + 1 }, (_, index) => FIRST + index);

it.each(seeds)('shows every message once and loses none, whatever breaks: %i', async (seed) => {
  const next = random(seed);
  const pick = <T,>(all: readonly T[]): T => all[Math.floor(next() * all.length)]!;
  const records = new FakeRecords();
  const agents: FakeBackend[] = [];
  const engine = async (home?: string): Promise<FakeHub> => {
    agents.push(new FakeBackend({}, records));
    return startHub([agents.at(-1)!], home ? { home } : {});
  };
  let fake = await engine();
  const codex = () => agents.at(-1)!;
  for (const session of SESSIONS) {
    codex().row(session, { folder: '/work/site' });
    codex().write(session, 'user', `Hello ${session}`);
    codex().write(session, 'assistant', 'Hi');
  }
  codex().say({ type: 'changed' });
  const isBusy = (session: string): boolean => codex().stamp(session) === undefined;

  const log: string[] = [];
  const twice: string[] = [];
  const watch = (store: Store): Store => {
    store.watch(() => {
      for (const session of SESSIONS) {
        const texts = shown(store, `desk/codex:${session}`);
        const double = texts.find((text, index) => /^m\d+$/.test(text) && texts.indexOf(text) !== index);
        if (double) twice.push(`${double} in ${session} after ${log.length} steps`);
      }
    });
    return store;
  };
  let line = new Line(fake);
  let host: Shell = shell({ sources: [{ id: 'desk', kind: 'local' }] });
  let store = watch(new Store(host, [line]));
  const sent: string[] = [];
  const text = (): string => {
    sent.push(`m${sent.length + 1}`);
    log[log.length - 1] += ` ${sent.at(-1)}`;
    return sent.at(-1)!;
  };
  await pass(500);
  store.open('desk/codex:a');

  for (let step = 0; step < STEPS; step += 1) {
    const deed = pick(DEEDS);
    const session = pick(SESSIONS);
    const key = `desk/codex:${session}`;
    const conv = store.now().convs[key];
    log.push(`${deed} ${session}`);
    switch (deed) {
      case 'send':
        void store.send(key, { text: text(), ...(next() < 0.5 ? { as: 'wait' as const } : {}) });
        break;
      case 'create':
        if (store.now().seats[0]) void store.create({ agent: store.now().seats[0]!.id, text: text(), place: 'desk/project-site' });
        break;
      case 'edit':
        if (conv?.queued[0]) void store.edit(key, conv.queued[0].nonce);
        break;
      case 'again': {
        const lost = conv?.unsure[0] ?? store.now().echoes[key]?.find(({ state }) => state === 'failed' || state === 'unsure');
        if (lost) void store.again(key, lost.nonce);
        break;
      }
      case 'open':
        store.open(key);
        break;
      case 'cut':
        if (line.isUp) line.cut();
        break;
      case 'rise':
        line.losesAnswers = false;
        line.start();
        break;
      case 'lose':
        line.losesAnswers = true;
        break;
      case 'begin':
        if (!isBusy(session)) codex().begin(session);
        break;
      case 'finish':
        if (isBusy(session)) codex().finish(session, `Reply ${step}`);
        break;
      case 'wait':
        await pass(Math.floor(next() * 1_500));
        break;
      case 'long':
        await pass(12_000);
        break;
      case 'source':
        if (line.isUp) line.cut();
        store.use([line = new Line(fake)]);
        break;
      case 'page': {
        // A page that ends leaves only what its shell has kept.
        const last = keptBy(host);
        const convs = new Map(host.of('keep/conv').map((kept) => [kept.key, kept.conv] as const));
        store.stop();
        if (line.isUp) line.cut();
        line = new Line(fake);
        const before = host.sent.filter(({ t }) => t.startsWith('keep/'));
        host = shell({ sources: [{ id: 'desk', kind: 'local' }], last });
        for (const [one, kept] of convs) if (kept) host.convs.set(one, kept);
        host.sent.push(...before);
        store = watch(new Store(host, [line]));
        break;
      }
      case 'engine': {
        const isUp = line.isUp;
        if (isUp) line.cut();
        fake.crash();
        fake = await engine(fake.home);
        store.use([line = new Line(fake)]);
        if (!isUp) line.cut();
      }
    }
    if (next() < 0.6) await pass(50 + Math.floor(next() * 200));
  }

  // Everything comes back, every turn ends, and everything has time to settle.
  if (line.isUp) line.cut();
  line.losesAnswers = false;
  line.start();
  await pass(8_000);
  for (let round = 0; round < 20; round += 1) {
    for (const session of SESSIONS) if (isBusy(session)) codex().finish(session, `End ${round}`);
    await pass(1_500);
  }
  for (const { key } of store.now().rows) {
    store.open(key);
    await pass(9_000);
  }

  const story = `seed ${seed}: ${log.join(', ')}`;
  expect(sent.length, story).toBeGreaterThan(0);
  expect(twice, story).toEqual([]);
  const got = agents.flatMap((agent) => agent.got.map((message) => message.text));
  const { drafts, echoes, rows } = store.now();
  const all = [...new Set([...rows.map(({ key }) => key), ...Object.keys(echoes)])].flatMap((key) => shown(store, key));
  const written = Object.values(drafts).flatMap((draft) => draft?.text.split(/\n+/) ?? []);
  const problems = sent.flatMap((one) => {
    const [times, seen, isDraft] = [got.filter((text) => text === one).length, all.filter((text) => text === one).length, written.includes(one)];
    if (times > 1) return [`${one} reached the Agent ${times} times`];
    if (seen + (isDraft ? 1 : 0) !== 1) return [`${one} reached the Agent ${times} times, is shown ${seen} times${isDraft ? ' and is a draft' : ''}`];
    return [];
  });
  expect(problems, story).toEqual([]);
  expect(rowsOf(store), story).toEqual(await truth(fake));
  store.stop();
  fake.crash();
});

it('shows every conversation once an Agent that is slow to list them has done so', async () => {
  const [codex, claude] = [new FakeBackend(), new FakeBackend({ agent: 'claude-code' })];
  for (let index = 0; index < 60; index += 1) codex.row(`c${index}`, { folder: '/work/site' });
  claude.row('x', { folder: '/work/site' });
  claude.write('x', 'user', 'Hello');
  claude.write('x', 'assistant', 'Hi');
  claude.before.list = () => new Promise((resolve) => setTimeout(resolve, 2_500));
  const fake = await startHub([codex, claude], { waits: false });
  const store = new Store(shell({ sources: [{ id: 'desk', kind: 'local' }] }), [new Line(fake)]);
  store.open('desk/claude-code:x');
  await pass(8_000);
  expect(store.now().convs['desk/claude-code:x']?.turns).toHaveLength(1);
  expect(rowsOf(store)).toHaveLength(61);
  expect(rowsOf(store)).toEqual(await truth(fake));
  store.stop();
});
