import AsyncStorage from '@react-native-async-storage/async-storage';
import type { BackendKind, ChatMessage, SessionUpdate } from '@clawket/agent-protocol';
import { innerKey, Refused, type Access, type Conv, type Turn } from '@clawket/inbox';

import { enqueueMessage, getMessageQueueStore, messageQueueScopeKey, resetMessageQueueStore } from '../chat/messageQueue';
import { beginSend, closeSend, settleSend } from '../chat/send-ledger';
import { flush, session } from '../connection/__fixtures__/live-connections';
import { resetSessionHistory } from '../connection/session-reset';
import { ChatCacheService } from '../services/chat-cache';
import { fakeTime, FULL, MAIN, pass, setUp, Told } from './__fixtures__/sources';

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));

const T0 = 1_800_000_000_000;
const BACKENDS: BackendKind[] = ['openclaw', 'hermes', 'local-model', 'pi', 'codex', 'claude-code', 'deepseek-harness'];

const said = (id: string, role: ChatMessage['role'], text: string, at: number): ChatMessage => ({ id, role, text, timestampMs: T0 + at });
/** Questions and answers, `from` the oldest. */
const talk = (count: number, from = 1): ChatMessage[] => Array.from({ length: count }, (_, index) => from + index)
  .flatMap((n) => [said(`q${n}`, 'user', `question ${n}`, n * 1_000 - 900_000), said(`a${n}`, 'assistant', `answer ${n}`, n * 1_000 - 899_500)]);
const words = (turns: readonly Turn[]) => turns.flatMap(({ me, reply }) => [...(me ? [me.text] : []), ...reply.map(({ text }) => text)]);
const why = (asked: Promise<unknown>) => asked.then(() => null, (reason: unknown) => (reason as Refused).why);

/** One connection of each name, with `told` behind its main conversation. */
async function talking(backends: Record<string, BackendKind>, told: Record<string, Told>, settings?: Parameters<typeof setUp>[1]) {
  const ids = Object.keys(backends);
  const world = await setUp({ ids, backends }, settings);
  const { adaptersOf, coordinator, open, source } = world;
  for (const id of ids) {
    const [adapter] = adaptersOf(id);
    if (told[id]) told[id].serve((one) => coordinator.getAdapter(id) === one)(adapter!);
  }
  await open(...ids);
  const key = (id: string, of = MAIN) => innerKey(backends[id]!, of);
  const conv = (id: string, more: { cursor?: string; ahead?: true } = {}) => source(id).ask('conv', { key: key(id), ...more });
  const say = async (id: string, ...updates: SessionUpdate[]) => {
    for (const update of updates) adaptersOf(id)[0]!.emitUpdate(update);
    await flush();
  };
  return { ...world, conv, key, say };
}

const run = (runId: string, ...texts: { chunk?: string; snapshot?: string }[]): SessionUpdate[] => [
  { type: 'run_started', sessionKey: MAIN, runId },
  ...texts.map(({ chunk, snapshot }): SessionUpdate => (
    { type: 'agent_message_chunk', sessionKey: MAIN, runId, text: chunk ?? snapshot!, mode: chunk ? 'append' : 'replace' } as SessionUpdate)),
];
const ended = (runId: string, text?: string, stopReason = 'end_turn'): SessionUpdate => ({
  type: 'run_finished', sessionKey: MAIN, runId, stopReason,
  ...(text ? { message: { role: 'assistant', content: text } } : {}),
} as SessionUpdate);

beforeEach(async () => {
  await AsyncStorage.clear();
  resetMessageQueueStore();
  fakeTime();
  jest.setSystemTime(T0);
});
afterEach(() => jest.useRealTimers());

describe('a conversation', () => {
  it.each(BACKENDS)('of %s is read once when it is opened, and once more when a run ends', async (backend) => {
    const told = new Told(talk(2), backend !== 'openclaw');
    const { conv, end, forget, key, say, seen, source } = await talking({ alpha: backend }, { alpha: told });
    source('alpha').view(key('alpha'), 'user');
    const first = await conv('alpha');
    expect(words(first.turns)).toEqual(['question 1', 'answer 1', 'question 2', 'answer 2']);
    expect(first).toMatchObject({ key: key('alpha'), asks: [], queued: [], unsure: [], route: { how: 'send' } });
    expect(first.live).toBeUndefined();
    expect(told.reads).toHaveLength(1);

    forget();
    await say('alpha', ...run('r1', { chunk: 'half ' }, { chunk: 'done' }));
    await pass(100);
    expect(seen('alpha', 'live').at(-1)!.live).toMatchObject({ runId: 'r1', text: 'half done' });
    told.messages = [...told.messages, said('q3', 'user', 'question 3', 0), said('a3', 'assistant', 'half done', 100)];
    await say('alpha', ended('r1', 'half done'));
    await pass(1_500);
    const last = seen('alpha', 'conv').at(-1)!.conv;
    expect(words(last.turns).slice(-2)).toEqual(['question 3', 'half done']);
    expect(last.live).toBeUndefined();
    expect(told.reads).toHaveLength(2);
    await end();
  });

  it('ends the same whether a reply came in pieces or as a whole each time', async () => {
    const after = async (...texts: { chunk?: string; snapshot?: string }[]) => {
      jest.setSystemTime(T0);
      await AsyncStorage.clear();
      const told = new Told(talk(1));
      const { conv, end, say, seen } = await talking({ alpha: 'codex' }, { alpha: told });
      await conv('alpha');
      await say('alpha', ...run('r1', ...texts));
      await pass(100);
      const live = seen('alpha', 'live').at(-1)!.live;
      // The history is late: what was streamed is what there is.
      told.broken = true;
      await say('alpha', ended('r1'));
      await pass(1_000);
      const turns = seen('alpha', 'conv').at(-1)!.conv.turns;
      await end();
      return { live, turns };
    };
    const pieces = await after({ chunk: 'one ' }, { chunk: 'two' });
    expect(words(pieces.turns)).toEqual(['question 1', 'answer 1', 'one two']);
    expect(await after({ snapshot: 'one ' }, { snapshot: 'one two' })).toEqual(pieces);
  });

  it('is told at most once in 60 ms while it is written', async () => {
    const { conv, end, forget, say, seen } = await talking({ alpha: 'codex' }, { alpha: new Told(talk(1)) });
    await conv('alpha');
    await say('alpha', ...run('r1'));
    await pass(200);
    forget();
    for (let n = 0; n < 60; n += 1) {
      await say('alpha', { type: 'agent_message_chunk', sessionKey: MAIN, runId: 'r1', text: `${n} `, mode: 'append' } as SessionUpdate);
      jest.advanceTimersByTime(10);
    }
    await pass(100);
    const live = seen('alpha', 'live');
    expect(live.length).toBeGreaterThan(5);
    expect(live.length).toBeLessThanOrEqual(11);
    expect(live.at(-1)!.live!.text).toMatch(/58 59$/);
    await end();
  });

  it('answers from this phone at once, and tells the computer\'s page when it comes', async () => {
    const told = new Told(talk(3));
    const first = await talking({ alpha: 'codex' }, { alpha: told });
    await first.conv('alpha');
    await flush();
    await first.end();

    told.messages = talk(4);
    told.gate = [];
    const { conv, end, seen } = await talking({ alpha: 'codex' }, { alpha: told });
    expect(words((await conv('alpha')).turns).at(-1)).toBe('answer 3');
    expect(seen('alpha', 'conv')).toEqual([]);
    told.gate[0]!.release();
    await flush();
    expect(words(seen('alpha', 'conv').at(-1)!.conv.turns).at(-1)).toBe('answer 4');
    await end();
  });

  it('read ahead comes from this phone alone', async () => {
    const told = new Told(talk(1));
    const { adaptersOf, conv, end, key, source } = await talking({ alpha: 'claude-code' }, { alpha: told });
    expect(await why(conv('alpha', { ahead: true }))).toEqual({ say: 'error.notCached' });
    source('alpha').view(key('alpha'), 'user');
    await conv('alpha');
    await flush();
    const contacts = adaptersOf('alpha')[0]!.contacts.length;
    const reads = told.reads.length;
    expect(words((await conv('alpha', { ahead: true })).turns)).toEqual(['question 1', 'answer 1']);
    expect(told.reads).toHaveLength(reads);
    expect(adaptersOf('alpha')[0]!.contacts).toHaveLength(contacts);
    await end();
  });

  it('says why there is nothing to show', async () => {
    const told = new Told([]);
    told.broken = true;
    const { conv, end, source } = await talking({ alpha: 'codex' }, { alpha: told });
    expect(await why(source('alpha').ask('conv', { key: 'codex:unknown' }))).toEqual({ say: 'route.gone' });
    expect(await why(conv('alpha'))).toEqual({ say: 'error.offline' });
    // The user tries again.
    told.broken = false;
    told.messages = talk(1);
    expect(words((await conv('alpha')).turns)).toEqual(['question 1', 'answer 1']);
    await end();
  });
});

describe('older messages', () => {
  it.each([['a cursor', true], ['the last so many', false]] as const)('of a backend that tells %s come page by page, none twice', async (_, cursors) => {
    const told = new Told(talk(70), cursors);
    const { conv, end } = await talking({ alpha: cursors ? 'codex' : 'openclaw' }, { alpha: told });
    let page: Conv = await conv('alpha');
    let turns = page.turns;
    expect(turns).toHaveLength(25);
    let pages = 0;
    while (page.cursor && pages < 9) {
      page = await conv('alpha', { cursor: page.cursor });
      turns = [...page.turns, ...turns];
      pages += 1;
    }
    expect(pages).toBe(2);
    expect(words(turns)).toEqual(told.messages.map(({ text }) => text));
    expect(new Set(turns.map(({ id }) => id)).size).toBe(70);
    await end();
  });

  it('of a turn the page has only half of make it whole', async () => {
    // 51 rows: the page begins with the answer to the question before it.
    const told = new Told([said('q0', 'user', 'question 0', -950_000), said('a0', 'assistant', 'answer 0', -949_000), ...talk(25).slice(1)]);
    const { conv, end, forget, seen } = await talking({ alpha: 'codex' }, { alpha: told });
    const page = await conv('alpha');
    expect(page.turns[0]).toMatchObject({ reply: [{ text: 'answer 0' }, { text: 'answer 1' }] });
    forget();
    await conv('alpha', { cursor: page.cursor! });
    await flush();
    const whole = seen('alpha', 'conv').at(-1)!.conv.turns;
    expect(whole[0]).toMatchObject({ me: { text: 'question 0' } });
    expect(words(whole)).toEqual(told.messages.map(({ text }) => text));
    await end();
  });

  it.each([
    ['a cursor of the backend', 'codex', 60],
    ['the last so many', 'openclaw', 60],
    ['what this phone saved', 'openclaw', 0],
  ] as const)('asked for twice at once from %s are there once', async (_, backend, told) => {
    const all = talk(60);
    if (!told) {
      await ChatCacheService.saveMessages(
        { gatewayConfigId: 'alpha', agentId: 'main', sessionKey: MAIN },
        all.map(({ id, role, text, timestampMs }) => ({ id: id!, role: role as 'user' | 'assistant', text, timestampMs })),
      );
    }
    const computer = new Told(talk(told), backend === 'codex');
    if (!told) computer.broken = true;
    const { conv, end } = await talking({ alpha: backend }, { alpha: computer });
    let page = await conv('alpha');
    let turns = page.turns;
    const cursors: string[] = [];
    while (page.cursor && cursors.length < 9) {
      cursors.push(page.cursor);
      const [first, second] = await Promise.all([conv('alpha', { cursor: page.cursor }), conv('alpha', { cursor: page.cursor })]);
      expect(second.turns).toEqual(first.turns);
      page = first;
      turns = [...page.turns, ...turns];
    }
    expect(cursors[0]).toMatch({ codex: /^page:/, openclaw: told ? /^last:/ : /^saved:/ }[backend]);
    expect(words(turns)).toEqual(all.map(({ text }) => text));
    expect(words((await conv('alpha')).turns)).toEqual(all.map(({ text }) => text));
    await end();
  });

  it('that come late do not undo what is newer', async () => {
    const told = new Told(talk(40));
    const { conv, end, say, seen } = await talking({ alpha: 'codex' }, { alpha: told });
    const page = await conv('alpha');
    told.gate = [];
    const older = conv('alpha', { cursor: page.cursor! });
    await flush();
    const [slow] = told.gate;
    told.gate = undefined;
    told.messages = [...talk(40), ...talk(1, 41)];
    await say('alpha', { type: 'history_reconciled', sessionKey: MAIN, history: told.page(MAIN) } as SessionUpdate);
    slow!.release();
    await older;
    await pass(1_500);
    expect(words(seen('alpha', 'conv').at(-1)!.conv.turns).at(-1)).toBe('answer 41');
    await end();
  });

  it('that only this phone still has come after those the computer has', async () => {
    const all = talk(60);
    await ChatCacheService.saveMessages(
      { gatewayConfigId: 'alpha', agentId: 'main', sessionKey: MAIN, sessionId: 'earlier' },
      all.slice(0, -50).map(({ id, role, text, timestampMs }) => ({ id: id!, role: role as 'user' | 'assistant', text, timestampMs })),
    );
    // The computer began anew under the same key and tells only what came since.
    const { conv, end } = await talking({ alpha: 'openclaw' }, { alpha: new Told(all.slice(-50), false) });
    await conv('alpha');
    await flush();
    let page = await conv('alpha');
    let turns = page.turns;
    expect(turns).toHaveLength(25);
    let pages = 0;
    while (page.cursor && pages < 9) {
      page = await conv('alpha', { cursor: page.cursor });
      turns = [...page.turns, ...turns];
      pages += 1;
    }
    expect(pages).toBe(2);
    expect(words(turns)).toEqual(all.map(({ text }) => text));
    await end();
  });
});

describe('a gap', () => {
  it('in the middle of a run goes on with what the computer knows of it', async () => {
    const told = new Told(talk(1));
    const { adaptersOf, conv, coordinator, end, forget, say, seen, told: events } = await talking({ alpha: 'codex' }, { alpha: told });
    await conv('alpha');
    await say('alpha', ...run('r1', { chunk: 'The first ' }));
    await pass(1_500);
    const reads = told.reads.length;
    forget();
    told.messages = [...talk(1), said('q2', 'user', 'question 2', 0)];
    told.activeRun = { runId: 'r1', text: 'The first and the second ', startedAtMs: T0 };
    const [adapter] = adaptersOf('alpha');
    adapter!.emitState('reconnecting');
    adapter!.emitState('ready');
    await coordinator.whenIdle();
    await pass(200);
    const after = events('alpha');
    expect(after.slice(after.indexOf('up')).slice(0, 3)).toEqual(['up', 'hello', 'conv']);
    expect(told.reads).toHaveLength(reads + 1);
    expect(seen('alpha', 'conv').at(-1)!.conv.live).toMatchObject({ runId: 'r1', text: 'The first and the second', startedAt: T0 });
    await say('alpha', { type: 'agent_message_chunk', sessionKey: MAIN, runId: 'r1', text: 'part', mode: 'append' } as SessionUpdate);
    await pass(100);
    expect(seen('alpha', 'live').at(-1)!.live!.text).toBe('The first and the second part');
    await end();
  });

  it('in the middle of a reply after a tool shows it once, whatever the history has of it', async () => {
    const step = { id: 'toolcall_w1', role: 'tool', text: '', timestampMs: T0 + 20, tool: { name: 'exec', status: 'success', input: { command: 'date' }, output: 'Friday' } } as ChatMessage;
    const asked = [...talk(1), said('q2', 'user', 'question 2', 0), said('h1', 'assistant', 'I look first.', 10), step];
    const whole = 'The roof is dry.';
    for (const backend of ['openclaw', 'codex'] as const) {
      const told = new Told(asked, backend !== 'openclaw');
      const { adaptersOf, conv, coordinator, end, forget, say, seen } = await talking({ alpha: backend }, { alpha: told });
      await conv('alpha');
      await say('alpha', ...run('r1', { chunk: backend === 'openclaw' ? 'I look first.' : 'The roof' }));
      for (const [index, written] of [[], ['The'], [whole]].entries()) {
        told.messages = [...asked, ...written.map((text) => said('h2', 'assistant', text, 30))];
        told.activeRun = { runId: 'r1', text: 'I look first.\nThe roof is dr', startedAtMs: T0 };
        forget();
        const [adapter] = adaptersOf('alpha');
        adapter!.emitState('reconnecting');
        adapter!.emitState('ready');
        await coordinator.whenIdle();
        await pass(200);
        const { live, turns } = seen('alpha', 'conv').at(-1)!.conv;
        expect([backend, index, live?.text, turns.at(-1)!.reply]).toEqual([backend, index, 'The roof is dr', []]);
      }
      // The history is late with the last words.
      told.messages = asked;
      told.activeRun = undefined;
      forget();
      await say('alpha', ended('r1', backend === 'openclaw' ? `I look first.\n${whole}` : whole));
      await pass(1_500);
      expect(seen('alpha', 'conv').at(-1)!.conv.turns.at(-1)!.reply.map(({ text }) => text)).toEqual([whole]);
      await end();
    }
  });

  it('shows a paragraph once where this phone is ahead of the computer, and keeps the reply before the run', async () => {
    const paragraph = said('h1', 'assistant', 'The roof of the shed', -7_000);
    for (const [name, prompt, reply] of [
      // The run began 10 seconds ago by the computer's clock, and just now by this phone's.
      ['its own question', said('q2', 'user', 'question 2', -10_000), []],
      ['an earlier question', said('q2', 'user', 'question 2', -60_000), [paragraph.text]],
    ] as const) {
      jest.setSystemTime(T0);
      await AsyncStorage.clear();
      const told = new Told([...talk(1), prompt]);
      const { conv, end, say, seen } = await talking({ alpha: 'codex' }, { alpha: told });
      await conv('alpha');
      told.messages = [...talk(1), prompt, paragraph];
      told.activeRun = { runId: 'r1', text: '' };
      await say('alpha', ...run('r1', { chunk: 'The roof of the shed is' }));
      await pass(1_500);
      const { live, turns } = seen('alpha', 'conv').at(-1)!.conv;
      expect([name, live?.text, turns.at(-1)!.reply.map(({ text }) => text)]).toEqual([name, 'The roof of the shed is', reply]);
      await end();
    }
  });

  it('does not put what a stop cut off below the next question', async () => {
    const step = (id: string, at: number) => ({ id: `toolcall_${id}`, role: 'tool', text: '', timestampMs: T0 + at, tool: { name: 'exec', status: 'success', input: { command: 'date' }, output: 'Friday' } }) as ChatMessage;
    // In the second round the computer is a minute ahead, so the run ends before it was asked for.
    for (const ahead of [0, 60_000]) {
      jest.setSystemTime(T0);
      await AsyncStorage.clear();
      const told = new Told([...talk(1), said('q2', 'user', 'question 2', ahead)]);
      const { conv, end, say, seen } = await talking({ alpha: 'codex' }, { alpha: told });
      const last = () => words([seen('alpha', 'conv').at(-1)!.conv.turns.at(-1)!]);
      await conv('alpha');
      if (!ahead) told.messages = [...told.messages, said('h1', 'assistant', 'I look first.', 10), step('w1', 20), said('h2', 'assistant', 'Now the shed.', 30), step('w2', 40)];
      await say('alpha', ...run('r1', { chunk: 'The roof of the' }));
      await pass(500);
      await say('alpha', ended('r1', undefined, 'cancelled'));
      await pass(1_500);
      expect([ahead, last()]).toEqual([ahead, ['question 2', 'The roof of the']]);
      told.messages = [...told.messages, said('q3', 'user', 'question 3', ahead + 90_000)];
      await say('alpha', { type: 'agent_message', sessionKey: MAIN, messageId: 'm3', message: { role: 'assistant', content: 'Later.' } } as SessionUpdate);
      await pass(2_500);
      expect([ahead, last()]).toEqual([ahead, ['question 3']]);
      await end();
    }
  });

  it('drops an answer that belongs to the socket before it', async () => {
    const told = new Told(talk(1));
    const { adaptersOf, conv, coordinator, end, seen } = await talking({ alpha: 'codex' }, { alpha: told });
    told.gate = [];
    const first = conv('alpha');
    await flush();
    const [slow] = told.gate;
    told.gate = undefined;
    told.messages = talk(2);
    const [adapter] = adaptersOf('alpha');
    adapter!.emitState('reconnecting');
    adapter!.emitState('ready');
    await coordinator.whenIdle();
    await flush();
    // It does not wait for the old one, which may never be answered.
    expect(words((await first).turns).at(-1)).toBe('answer 2');
    slow!.release();
    await flush();
    expect(words(seen('alpha', 'conv').at(-1)?.conv.turns ?? (await conv('alpha')).turns).at(-1)).toBe('answer 2');
    await end();
  });
});

describe('several connections', () => {
  it('read only the one on screen, and only while it is in use', async () => {
    const told = { alpha: new Told(talk(1)), beta: new Told(talk(2)) };
    const { conv, coordinator, end, key, source } = await talking({ alpha: 'openclaw', beta: 'hermes' }, told);
    await pass(5_000);
    expect(told.alpha.reads).toEqual([]);
    expect(told.beta.reads).toEqual([]);
    source('beta').view(key('beta'), 'user');
    expect(words((await conv('beta')).turns).at(-1)).toBe('answer 2');
    expect(coordinator.getSnapshot().activeConnectionId).toBe('beta');
    expect(told.beta.reads.map(({ inUse }) => inUse)).toEqual([true]);
    expect(told.alpha.reads).toEqual([]);
    await end();
  });

  it('read no further once another one is in use, and go on when they are back', async () => {
    const told = { alpha: new Told(talk(1)), beta: new Told(talk(2)) };
    const { conv, coordinator, end, key, source, sources } = await talking({ alpha: 'codex', beta: 'codex' }, told);
    // Nothing to see on the first page, so one more is read.
    jest.spyOn(told.alpha, 'page').mockImplementationOnce((of) => ({
      key: of, sessionId: 'first', messages: [], hasActiveRun: false, pagination: 'cursor', nextCursor: '2',
    }));
    told.alpha.gate = [];
    source('alpha').view(key('alpha'), 'user');
    const page = conv('alpha');
    await flush();
    await sources.broker.withActive('beta', async () => {
      told.alpha.gate![0]!.release();
      told.alpha.gate = undefined;
      await flush();
      expect(coordinator.getSnapshot().activeConnectionId).toBe('beta');
      expect(told.alpha.reads).toHaveLength(1);
    }, { errand: 'command' });
    await pass(500);
    expect(words((await page).turns)).toEqual(['question 1', 'answer 1']);
    expect(told.alpha.reads.every(({ inUse }) => inUse)).toBe(true);
    await end();
  });

  it('one that does not answer keeps nothing from the others', async () => {
    const told = { alpha: new Told(talk(1)), beta: new Told(talk(2)) };
    told.alpha.gate = [];
    const { conv, end, key, say, seen, source } = await talking({ alpha: 'openclaw', beta: 'codex' }, told);
    const stuck = why(conv('alpha'));
    await flush();
    source('alpha').view(undefined);
    source('beta').view(key('beta'), 'user');
    expect(words((await conv('beta')).turns).at(-1)).toBe('answer 2');
    expect(await stuck).toEqual({ say: 'error.notCached' });
    await say('beta', ...run('r1', { chunk: 'here' }));
    await pass(100);
    expect(seen('beta', 'live').at(-1)!.live!.text).toBe('here');
    await end();
  });

  it('hear of each other\'s requests and ends without reading anything', async () => {
    const told = { alpha: new Told(talk(1)), beta: new Told(talk(1)) };
    const { adaptersOf, conv, end, forget, key, say, seen, source } = await talking({ alpha: 'openclaw', beta: 'openclaw' }, told);
    await conv('alpha');
    adaptersOf('beta')[0]!.emitSessions([
      session('beta'),
      session('beta', { key: 'agent:main:subagent:helper', kind: 'subagent', parentSessionKey: MAIN }),
    ]);
    await pass(500);
    source('beta').front(false);
    forget();
    await say('beta', ...run('r1', { chunk: 'All is well.' }), {
      type: 'approval_requested',
      approval: { id: 'x1', kind: 'exec', sessionKey: 'agent:main:subagent:helper', command: 'ls', createdAtMs: T0, expiresAtMs: T0 + 60_000 },
    } as unknown as SessionUpdate);
    await pass(200);
    await say('beta', ended('r1', 'All is well.'));
    await pass(1_000);
    // In the background nothing else is told.
    expect(new Set([...seen('beta', 'live'), ...seen('beta', 'item'), ...seen('beta', 'conv')]).size).toBe(0);
    expect(seen('beta', 'asks')).toEqual([expect.objectContaining({ key: key('beta'), asks: [expect.objectContaining({ type: 'approval', detail: 'ls' })] })]);
    expect(seen('beta', 'done')).toEqual([{ t: 'done', key: key('beta'), state: 'done', line: 'All is well.' }]);
    expect(told.beta.reads).toEqual([]);
    await end();
  });
});

describe('the end of a run', () => {
  const trouble = (message: string, runId?: string): SessionUpdate => ({ type: 'error', sessionKey: MAIN, code: 'server', message, ...(runId ? { runId } : {}) });
  const QUOTA = 'The model account has insufficient credits or quota.';

  it.each(BACKENDS)('of %s is not an error said while it goes on', async (backend) => {
    const told = new Told(talk(1));
    const { conv, end, forget, say, seen, source } = await talking({ alpha: backend }, { alpha: told });
    source('alpha').view(innerKey(backend, MAIN), 'user');
    await conv('alpha');
    told.activeRun = { runId: 'r1', text: 'before ', startedAtMs: T0 };
    await say('alpha', ...run('r1', { chunk: 'before ' }));
    forget();
    await say('alpha', trouble('Not confirmed yet.', 'r1'));
    await pass(2_000);
    expect(seen('alpha', 'done')).toEqual([]);
    await say('alpha', { type: 'agent_message_chunk', sessionKey: MAIN, runId: 'r1', text: 'after', mode: 'append' } as SessionUpdate);
    await pass(100);
    expect(seen('alpha', 'live').at(-1)!.live).toMatchObject({ runId: 'r1', text: 'before after' });
    told.activeRun = undefined;
    await say('alpha', ended('r1', 'before after'));
    await pass(1_000);
    expect(seen('alpha', 'done').map(({ line, state }) => ({ line, state }))).toEqual([{ state: 'done', line: 'before after' }]);
    await end();
  });

  it('that nobody tells after an error comes from the history', async () => {
    const told = new Told(talk(1));
    const { conv, end, say, seen } = await talking({ alpha: 'codex' }, { alpha: told });
    await conv('alpha');
    await say('alpha', ...run('r1', { chunk: 'x' }), trouble('Not confirmed yet.', 'r1'));
    await pass(100);
    expect(seen('alpha', 'live').at(-1)!.live).toMatchObject({ runId: 'r1' });
    await say('alpha', { type: 'history_reconciled', sessionKey: MAIN, history: told.page(MAIN) } as SessionUpdate);
    expect(seen('alpha', 'conv').at(-1)!.conv.live).toBeUndefined();
    await end();
  });

  it.each([
    ['that asks for something is told with what it asks', ended('r1', 'Shall I go on?'), [{ state: 'ask', line: 'go on?' }]],
    ['that only says that it is done is told as done', ended('r1', 'All done.'), [{ state: 'done', line: 'All done.' }]],
    ['that failed for a known reason is told with it', {
      ...ended('r1', undefined, 'error'),
      terminalMessage: { id: 'n1', role: 'system', text: QUOTA, timestampMs: T0 },
    }, [{ state: 'stuck', line: { say: 'stop.usage' } }]],
    ['is told once with the reason of the error before it', [trouble(QUOTA, 'r1'), ended('r1', undefined, 'error')], [{ state: 'stuck', line: { say: 'stop.usage' } }]],
    ['is told with the reason of an error that names no run', [trouble(QUOTA), ended('r1', undefined, 'error')], [{ state: 'stuck', line: { say: 'stop.usage' } }]],
    ['is told without the reason of another run', [trouble(QUOTA, 'r0'), ended('r1', undefined, 'error')], [{ state: 'stuck', line: { say: 'stop.error' } }]],
    ['is told without the words of a provider', [trouble('raw words of a provider', 'r1'), ended('r1', undefined, 'error')], [{ state: 'stuck', line: { say: 'stop.error' } }]],
    ['that comes twice is told once', [ended('r1', 'All done.'), ended('r1', 'All done.')], [{ state: 'done', line: 'All done.' }]],
    ['that the user stopped is not told', ended('r1', 'Half', 'cancelled'), []],
    ['of a sub-agent is not told', { ...ended('r1', 'x'), sessionKey: 'agent:main:subagent:helper' }, []],
  ])('%s', async (_, last, expected) => {
    const judge: NonNullable<Parameters<typeof setUp>[1]>['judge'] = (reply) => (
      reply.endsWith('?') ? { state: 'ask', line: 'go on?' } : { state: 'done', line: reply });
    const { end, forget, key, say, seen } = await talking({ alpha: 'openclaw' }, {}, { judge });
    forget();
    await say('alpha', ...run('r1', { chunk: 'x' }), ...[last].flat() as SessionUpdate[]);
    await pass(1_000);
    expect(seen('alpha', 'done')).toEqual(expected.map((each) => ({ t: 'done', key: key('alpha'), ...each })));
    await end();
  });
});

describe('what an account may see', () => {
  it('is the last two messages where only a preview is open, and nothing where it is locked', async () => {
    const told = new Told(talk(40));
    const { conv, end, seen, source, sources } = await talking({ alpha: 'codex' }, { alpha: told });
    const allow = (...rules: Access['rules']) => sources.surround({ access: { full: false, canAdd: false, rules } });
    allow({ source: source('alpha').id, level: 'preview' });
    const page = await conv('alpha');
    expect(words(page.turns)).toEqual(['question 40', 'answer 40']);
    expect(page.cursor).toBeUndefined();
    expect(page.route).toEqual({ how: 'no', why: { say: 'error.locked' } });
    // Bought while it is open.
    sources.surround({ access: FULL });
    expect(seen('alpha', 'conv').at(-1)!.conv.turns).toHaveLength(25);
    allow();
    expect(await why(conv('alpha'))).toEqual({ say: 'error.locked' });
    expect(await why(conv('alpha', { ahead: true }))).toEqual({ say: 'error.locked' });
    await end();
  });

  it('leaves the words of a run in a preview, which does not get the run', async () => {
    const told = new Told([...talk(1), said('q2', 'user', 'question 2', 0), said('h1', 'assistant', 'The roof of the shed', 10)]);
    const { conv, end, say, seen, source, sources } = await talking({ alpha: 'codex' }, { alpha: told });
    sources.surround({ access: { full: false, canAdd: false, rules: [{ source: source('alpha').id, level: 'preview' }] } });
    const before = words((await conv('alpha')).turns);
    expect(before).toEqual(['question 2', 'The roof of the shed']);
    told.activeRun = { runId: 'r1', text: 'The roof of the shed is', startedAtMs: T0 };
    await say('alpha', ...run('r1', { chunk: 'The roof of the shed is' }));
    await pass(1_500);
    const during = seen('alpha', 'conv').at(-1)!.conv;
    expect([words(during.turns), during.live, seen('alpha', 'live')]).toEqual([before, undefined, []]);
    // Bought while it is written.
    sources.surround({ access: FULL });
    const { live, turns } = seen('alpha', 'conv').at(-1)!.conv;
    expect([live?.text, turns.at(-1)!.reply]).toEqual(['The roof of the shed is', []]);
    await end();
  });
});

describe('the conversation on screen', () => {
  it('is let go 20 seconds after the page said last that it shows it, but not in the background', async () => {
    const told = new Told(talk(1));
    const { conv, end, forget, key, say, seen, source, sources } = await talking({ alpha: 'codex' }, { alpha: told });
    const look = jest.spyOn(sources.broker, 'view');
    source('alpha').view(key('alpha'), 'user');
    await conv('alpha');
    expect(look.mock.calls).toEqual([['alpha', 'user']]);
    await pass(15_000);
    source('alpha').view(key('alpha'));
    source('alpha').front(false);
    await pass(60_000);
    source('alpha').front(true);
    await pass(15_000);
    forget();
    await say('alpha', ...run('r1', { chunk: 'x' }));
    await pass(100);
    expect(seen('alpha', 'live')).not.toEqual([]);
    await pass(10_000);
    expect(look.mock.calls.at(-1)).toEqual([null, 'page']);
    const reads = told.reads.length;
    forget();
    await say('alpha', ended('r1', 'x'));
    await pass(5_000);
    expect(told.reads).toHaveLength(reads);
    expect([...seen('alpha', 'live'), ...seen('alpha', 'conv')]).toEqual([]);
    await end();
  });

  it('shows what waits and what may not have arrived, and says at once when its route changes', async () => {
    const { conv, end, forget, key, say, seen } = await talking({ alpha: 'openclaw' }, { alpha: new Told(talk(1)) });
    await conv('alpha');
    forget();
    await say('alpha', ...run('r1'));
    expect(seen('alpha', 'asks').at(-1)).toMatchObject({ key: key('alpha'), asks: [], route: { how: expect.not.stringMatching(/^send$/) } });
    const store = getMessageQueueStore();
    const scope = messageQueueScopeKey('alpha', MAIN);
    store.update(scope, (state) => enqueueMessage(state, { id: 'm1', text: 'and then', createdAt: T0, images: [] }));
    await flush();
    expect(seen('alpha', 'conv').at(-1)!.conv.queued).toEqual([{ nonce: 'm1', text: 'and then', at: T0, state: 'waiting' }]);
    await end();
  });

  describe('with a message in the saved copy that may never have arrived', () => {
    const lost = (nonce: string, text: string, timestampMs = T0 - 5_000) => ({ id: `usr_${nonce}`, role: 'user' as const, text, timestampMs, idempotencyKey: nonce, sendUncertain: true });
    const keep = (...rows: ReturnType<typeof lost>[]) => ChatCacheService.saveMessages(
      { gatewayConfigId: 'alpha', agentId: 'main', sessionKey: MAIN, sessionId: 'first' },
      [{ id: 'q1', role: 'user', text: 'question 1', timestampMs: T0 - 899_000 }, ...rows],
    );
    const kept = async () => (await ChatCacheService.getTimelinePage('alpha', 'main', MAIN, { pageSize: 50 })).messages
      .flatMap(({ sendUncertain, text }) => (sendUncertain ? [text] : []));

    it.each(['the computer', 'this phone'])('shows and keeps it when %s answers first', async (first) => {
      await keep(lost('n1', 'never arrived'));
      const told = new Told(talk(1));
      if (first === 'this phone') told.gate = [];
      const { conv, end, key, seen, source } = await talking({ alpha: 'openclaw' }, { alpha: told });
      source('alpha').view(key('alpha'), 'user');
      if (first === 'the computer') await pass(100);
      const expected = [{ nonce: 'n1', text: 'never arrived', at: T0 - 5_000 }];
      const page = await conv('alpha');
      expect(page.unsure).toEqual(expected);
      expect(words(page.turns)).not.toContain('never arrived');
      told.gate?.[0]!.release();
      await pass(500);
      expect(seen('alpha', 'conv').at(-1)!.conv).toMatchObject({ unsure: expected, turns: [{ me: { text: 'question 1' }, reply: [{ text: 'answer 1' }] }] });
      expect(await kept()).toEqual(['never arrived']);
      await end();
    });

    it('says no more of it than the ledger, and nothing once it has arrived', async () => {
      await keep(lost('n1', 'in both'), lost('n2', 'let go'), lost('n3', 'arrived'), lost('n4', 'only saved'));
      const scope = messageQueueScopeKey('alpha', MAIN);
      for (const [nonce, text] of [['n1', 'in both'], ['n2', 'let go']] as const) {
        beginSend(scope, { id: `usr_${nonce}`, nonce, text, createdAt: T0 - 6_000, images: [] });
      }
      settleSend(scope, 'n1', 'unsure');
      closeSend(scope, 'n2');
      const { conv, end } = await talking({ alpha: 'openclaw' }, { alpha: new Told([{ ...said('q1', 'user', 'arrived', -5_000), idempotencyKey: 'n3' }]) });
      await conv('alpha');
      await pass(500);
      expect((await conv('alpha')).unsure.map(({ text }) => text)).toEqual(['in both', 'only saved']);
      expect(await kept()).not.toContain('arrived');
      await end();
    });
  });

  it('that has no row yet is opened with its connection, and read once the row is there', async () => {
    // Four are watched beside the one in use, so nobody watches the last.
    const ids = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta'];
    const told = new Told(talk(2));
    const { coordinator, end, open, prepare, seen, source, told: events } = await setUp({ ids, backends: { zeta: 'claude-code' } });
    prepare.set('zeta', (adapter) => {
      told.serve((one) => coordinator.getAdapter('zeta') === one)(adapter);
      adapter.sessions = [session('zeta'), session('zeta', { key: 'late', kind: 'direct', updatedAt: T0 })];
    });
    await open(...ids);
    await pass(20_000);
    expect(events('zeta').filter((event) => event.startsWith('down')).at(-1)).toBe('down unwatched');
    // A restored page connects nothing.
    source('zeta').view('claude-code:late');
    await pass(1_000);
    expect(coordinator.getSnapshot().activeConnectionId).toBe('alpha');
    source('zeta').view('claude-code:late', 'user');
    await pass(1_000);
    expect(coordinator.getSnapshot().activeConnectionId).toBe('zeta');
    expect(told.reads).toHaveLength(1);
    expect(words(seen('zeta', 'conv').at(-1)!.conv.turns).at(-1)).toBe('answer 2');
    await end();
  });

  it('goes on when it fell off the end of a full list, which is all that the backend tells', async () => {
    const told = new Told(talk(1), false);
    const { adaptersOf, conv, end, forget, key, say, seen, source } = await talking({ alpha: 'openclaw' }, { alpha: told });
    const others = (from: number) => Array.from({ length: 199 }, (_, index) => (
      session('alpha', { key: `talk-${from + index}`, kind: 'direct', updatedAt: 1_000 + from - index })));
    const old = session('alpha', { key: 'old', kind: 'direct', title: 'Old', updatedAt: 1 });
    const list = async (sessions: ReturnType<typeof others>) => {
      adaptersOf('alpha')[0]!.emitSessions(sessions);
      await pass(1_000);
    };
    await list([...others(0), old]);
    const id = key('alpha', 'old');
    source('alpha').view(id, 'user');
    await source('alpha').ask('conv', { key: id });
    await list([session('alpha', { key: 'new', kind: 'direct', updatedAt: 9_000 }), ...others(0)]);
    expect(seen('alpha', 'gone')).toEqual([]);

    forget();
    const at = (update: SessionUpdate) => ({ ...update, sessionKey: 'old' }) as SessionUpdate;
    told.activeRun = { runId: 'r1', text: 'on it' };
    await say('alpha', ...run('r1', { chunk: 'on it' }).map(at));
    await pass(1_000);
    // The computer was asked meanwhile, so its page brought the same.
    expect(seen('alpha', 'conv').at(-1)!.conv).toMatchObject({ key: id, live: { runId: 'r1', text: 'on it' } });
    expect(seen('alpha', 'live').at(-1)).toMatchObject({ key: id, live: { runId: 'r1' } });
    expect(seen('alpha', 'item').at(-1)!.item).toMatchObject({ key: id, title: 'Old', state: 'run' });
    told.activeRun = undefined;
    told.messages = [...told.messages, said('q2', 'user', 'question 2', 0), said('a2', 'assistant', 'on it', 100)];
    await say('alpha', at(ended('r1', 'on it')));
    await pass(1_500);
    expect(words(seen('alpha', 'conv').at(-1)!.conv.turns).slice(-2)).toEqual(['question 2', 'on it']);
    expect(seen('alpha', 'done')).toMatchObject([{ key: id, state: 'done' }]);
    // The computer lists a conversation again as soon as something happens there.
    await list([{ ...old, updatedAt: 9_500 }, ...others(0)]);
    expect((await source('alpha').ask('conv', { key: id })).item).toMatchObject({ at: 9_500, state: 'done' });
    expect((await conv('alpha')).key).toBe(key('alpha'));
    await end();
  });

  it('is not opened any more when the page stopped saying that it shows it', async () => {
    const told = new Told(talk(1));
    const { adaptersOf, end, source } = await talking({ alpha: 'claude-code' }, { alpha: told });
    source('alpha').view('claude-code:late', 'user');
    await pass(21_000);
    adaptersOf('alpha')[0]!.emitSessions([session('alpha'), session('alpha', { key: 'late', kind: 'direct', updatedAt: T0 })]);
    await pass(1_000);
    source('alpha').view('claude-code:late');
    await pass(1_000);
    expect(told.reads).toEqual([]);
    await end();
  });

  it('keeps what a stopped run had said, and shows nothing of a reply that nobody is to see', async () => {
    const told = new Told(talk(1));
    const { conv, end, forget, say, seen } = await talking({ alpha: 'openclaw' }, { alpha: told });
    await conv('alpha');
    forget();
    await say('alpha', ...run('r1', { chunk: 'I began' }), ended('r1', undefined, 'cancelled'));
    await pass(1_500);
    expect(words(seen('alpha', 'conv').at(-1)!.conv.turns).at(-1)).toBe('I began');
    await say('alpha', ...run('r2', { chunk: 'NO_REPLY' }));
    await pass(100);
    expect(seen('alpha', 'live').at(-1)!.live).toMatchObject({ runId: 'r2', text: '' });
    await say('alpha', ended('r2', 'NO_REPLY'));
    await pass(1_500);
    expect(words(seen('alpha', 'conv').at(-1)!.conv.turns)).not.toContain('NO_REPLY');
    expect(seen('alpha', 'done')).toEqual([]);
    await end();
  });

  it('of a schedule is that of its newest run, and hears what that one says', async () => {
    const told = new Told(talk(1));
    const { adaptersOf, conv, end, forget, say, seen, source } = await talking({ alpha: 'openclaw' }, { alpha: told });
    const job = 'agent:main:cron:job1';
    adaptersOf('alpha')[0]!.emitSessions([session('alpha'), ...[1, 3, 2].map((n) => (
      session('alpha', { key: `${job}:run:${n}`, kind: 'cron', title: 'Morning mail', updatedAt: T0 + n })))]);
    await pass(500);
    const asked = jest.spyOn(told, 'page');
    expect(words((await source('alpha').ask('conv', { key: `openclaw:${job}` })).turns)).toEqual(['question 1', 'answer 1']);
    expect(asked.mock.calls.map(([key]) => key)).toEqual([`${job}:run:3`]);
    forget();
    await say('alpha', { type: 'run_started', sessionKey: `${job}:run:3`, runId: 'r1' }, { type: 'agent_message_chunk', sessionKey: `${job}:run:3`, runId: 'r1', text: 'mail', mode: 'append' } as SessionUpdate);
    await pass(100);
    expect(seen('alpha', 'live').at(-1)).toMatchObject({ key: `openclaw:${job}`, live: { text: 'mail' } });
    expect(await why(conv('alpha', { ahead: true }))).toEqual({ say: 'error.notCached' });
    await end();
  });

  it('starts over when it is reset on a native page', async () => {
    const told = new Told(talk(2));
    const { adaptersOf, conv, end, seen } = await talking({ alpha: 'openclaw' }, { alpha: told });
    await conv('alpha');
    told.sessionId = 'second';
    told.messages = [];
    await resetSessionHistory(adaptersOf('alpha')[0]!, 'main', MAIN);
    await pass(500);
    expect(seen('alpha', 'conv').at(-1)!.conv.turns).toEqual([]);
    await end();
  });
});

describe('Claude Code', () => {
  it('is contacted for one opening and for each end of a run, however long the conversation stays open', async () => {
    const told = new Told(talk(1));
    const { adaptersOf, conv, end, key, say, source } = await talking({ alpha: 'claude-code' }, { alpha: told });
    const [adapter] = adaptersOf('alpha');
    const before = adapter!.contacts.length;
    source('alpha').view(key('alpha'), 'user');
    await conv('alpha');
    await say('alpha', ...run('r1', { chunk: 'working' }));
    for (let left = 60 * 60_000; left > 0; left -= 8_000) {
      source('alpha').view(key('alpha'));
      jest.advanceTimersByTime(8_000);
      await flush(20);
    }
    await say('alpha', { type: 'agent_message', sessionKey: MAIN, message: said('x', 'assistant', 'by the way', 0) } as unknown as SessionUpdate);
    await pass(5_000);
    expect(told.reads).toHaveLength(1);
    await say('alpha', ended('r1', 'working'));
    await pass(5_000);
    // Its list is late to notice, twice.
    for (const hasActiveRun of [true, false, true, false]) {
      source('alpha').view(key('alpha'));
      adapter!.emitSessions([session('alpha', { hasActiveRun, updatedAt: Date.now() })]);
      await pass(5_000);
    }
    expect(told.reads).toHaveLength(2);
    expect(adapter!.contacts.slice(before).filter((contact) => contact !== 'probe')).toEqual([]);
    await end();
  });

  it('is not contacted by listing, events, reading ahead or a restored page of a connection that is only watched', async () => {
    const told = { alpha: new Told(talk(1)), beta: new Told(talk(1)) };
    const { adaptersOf, conv, end, key, say, source } = await talking({ alpha: 'openclaw', beta: 'claude-code' }, told);
    const [adapter] = adaptersOf('beta');
    const before = [...adapter!.contacts];
    await source('beta').ask('list', { of: 'older', cursor: '0' }).catch(() => undefined);
    await conv('beta', { ahead: true }).catch(() => undefined);
    await say('beta', ...run('r1', { chunk: 'x' }), ended('r1', 'x'));
    await pass(10_000);
    expect(told.beta.reads).toEqual([]);
    expect(adapter!.contacts).toEqual(before);
    expect(key('beta')).toBe(`claude-code:${MAIN}`);
    await end();
  });

  it('is not read for a restored page before the user opens it', async () => {
    const told = new Told(talk(1));
    const { conv, end, key, seen, source } = await talking({ alpha: 'claude-code' }, { alpha: told });
    source('alpha').view(key('alpha'));
    expect(await why(conv('alpha'))).toEqual({ say: 'error.notCached' });
    await pass(10_000);
    expect(told.reads).toEqual([]);
    source('alpha').view(key('alpha'), 'user');
    source('alpha').view(key('alpha'), 'user');
    await pass(100);
    expect(told.reads).toHaveLength(1);
    expect(words(seen('alpha', 'conv').at(-1)!.conv.turns)).toEqual(['question 1', 'answer 1']);
    await end();
  });

  it('is read when the user opened it before the list was here', async () => {
    const told = new Told(talk(1));
    const { adaptersOf, end, key, source } = await talking({ alpha: 'claude-code' }, { alpha: told });
    const late = `claude-code:late`;
    source('alpha').view(late, 'user');
    await pass(8_000);
    source('alpha').view(late);
    adaptersOf('alpha')[0]!.emitSessions([session('alpha'), session('alpha', { key: 'late', kind: 'direct', updatedAt: T0 })]);
    await pass(500);
    expect(told.reads).toHaveLength(1);
    source('alpha').view(late);
    await pass(100);
    expect(told.reads).toHaveLength(1);
    // Another restored page is not the one the user opened.
    source('alpha').view(key('alpha'));
    await pass(100);
    expect(told.reads).toHaveLength(1);
    await end();
  });

  it('is read once more after a gap while the conversation is open, also one in the background', async () => {
    const told = new Told(talk(1));
    const { adaptersOf, conv, coordinator, end, key, source } = await talking({ alpha: 'claude-code' }, { alpha: told });
    source('alpha').view(key('alpha'), 'user');
    await conv('alpha');
    source('alpha').front(false);
    await pass(30_000);
    source('alpha').front(true);
    await pass(2_000);
    expect(told.reads).toHaveLength(1);
    source('alpha').front(false);
    const [adapter] = adaptersOf('alpha');
    adapter!.emitState('reconnecting');
    adapter!.emitState('ready');
    await coordinator.whenIdle();
    await pass(30_000);
    source('alpha').front(true);
    await pass(2_000);
    expect(told.reads).toHaveLength(2);
    await end();
  });
});
