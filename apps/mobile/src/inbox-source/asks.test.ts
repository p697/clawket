import { askOfApproval, askOfQuestion } from '@clawket/inbox';
import type { AgentQuestion, ApprovalRequest, SessionDescriptor } from '@clawket/agent-protocol';

import type { ConnectionReader } from '../connection';
import { flush, session } from '../connection/__fixtures__/live-connections';
import { aggregateRoster } from '../connection/registry/roster-cache';
import { Asks, ownerOf } from './asks';

type Approval = Extract<ApprovalRequest, { kind: 'exec' | 'plugin' }>;
const MAIN = 'agent:main:main';
const question = (id: string, patch: Partial<AgentQuestion> = {}): AgentQuestion => ({ id, kind: 'input', title: `Question ${id}`, expiresAtMs: null, ...patch });
const command = (id: string, patch: Partial<Extract<Approval, { kind: 'exec' }>> = {}): Approval => ({ kind: 'exec', id, command: 'ls', expiresAtMs: null, ...patch });

const groupOf = (sessions: SessionDescriptor[]) => aggregateRoster([{
  connection: { id: 'one', backendKind: 'openclaw', transportKind: 'relay', label: 'One', createdAt: 1, isFreeSlot: true },
  agents: [
    { connectionId: 'one', agentId: 'main', name: 'Mira', isMain: true, mainSessionKey: MAIN },
    { connectionId: 'one', agentId: 'second', name: 'Otto', isMain: false, mainSessionKey: 'agent:second:main' },
  ],
  sessions, source: 'live', syncedAt: 1,
}], 'one')[0]!;

function setUp(sessions: SessionDescriptor[] = [session('one')]) {
  const state = { group: groupOf(sessions) as ReturnType<typeof groupOf> | undefined, generation: 1 as number | null };
  const lists = { all: undefined as undefined | jest.Mock, of: jest.fn(async (_key: string): Promise<unknown[]> => []) };
  const approvals = jest.fn(async (): Promise<unknown[]> => []);
  const changed = jest.fn();
  const asks = new Asks({
    reader: () => state.generation === null ? null : {
      capabilities: {}, generation: state.generation,
      questions: { ...(lists.all ? { all: lists.all } : {}), of: lists.of },
      approvals: { all: approvals },
    } as unknown as ConnectionReader,
    group: () => state.group,
    now: () => Date.now(),
    changed,
  });
  const shown = () => Object.fromEntries([...asks.byRow()].map(([key, list]) => [key, list.map(({ id }) => id)]));
  return { approvals, asks, changed, lists, shown, state };
}

beforeEach(() => jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'nextTick'] }));
afterEach(() => jest.useRealTimers());

describe('a request as the page sees it', () => {
  it('carries every question the phone can answer', () => {
    expect([
      question('a', { kind: 'select', options: ['Red', 'Blue'], message: 'For the roses' }),
      question('b', { kind: 'confirm', expiresAtMs: 9 }),
      question('c', { kind: 'input', placeholder: 'A name', prefill: 'Ann' }),
      question('d', { kind: 'editor', prefill: 'Dear' }),
      question('e', { kind: 'form', title: 'Two things', fields: [
        { id: 'x', title: 'Which?', header: 'Bed', options: [{ label: 'Left', description: 'Sunny' }], allowCustom: true, multiSelect: true },
        { id: 'y', title: 'Why?', options: [], allowCustom: true },
      ] }),
    ].map(askOfQuestion)).toEqual([
      { id: 'a', type: 'question', message: 'For the roses', fields: [{ id: 'value', title: 'Question a', kind: 'choice', custom: false, options: [{ id: 'Red', label: 'Red' }, { id: 'Blue', label: 'Blue' }] }] },
      { id: 'b', type: 'question', until: 9, fields: [{ id: 'value', title: 'Question b', kind: 'yesno', custom: false, options: [{ id: 'yes', label: { say: 'ask.yes' } }, { id: 'no', label: { say: 'ask.no' } }] }] },
      { id: 'c', type: 'question', fields: [{ id: 'value', title: 'Question c', kind: 'text', hint: 'A name', prefill: 'Ann', custom: false, options: [] }] },
      { id: 'd', type: 'question', fields: [{ id: 'value', title: 'Question d', kind: 'long', prefill: 'Dear', custom: false, options: [] }] },
      { id: 'e', type: 'question', message: 'Two things', fields: [
        { id: 'x', title: 'Which?', header: 'Bed', kind: 'choice', custom: true, multi: true, options: [{ id: 'Left', label: 'Left', description: 'Sunny' }] },
        { id: 'y', title: 'Why?', kind: 'text', custom: true, options: [] },
      ] },
    ]);
  });

  it('shows an approval complete, with only the decisions it was offered with', () => {
    expect([
      command('a', { reason: 'To look around', cwd: '/work', host: 'box' }),
      command('b', { category: 'file', decisions: ['allow-once', 'deny'] }),
      command('c', { category: 'permissions', subject: { kind: 'app', name: 'Notes' } }),
      command('d', { category: 'network', subject: { kind: 'site', name: 'example.org' } }),
      { kind: 'plugin', id: 'e', pluginId: null, title: 'Post it?', description: 'To the wall', detail: '{"a":1}', expiresAtMs: 5 } as Approval,
    ].map(askOfApproval)).toEqual([
      { id: 'a', type: 'approval', kind: 'command', title: { say: 'ask.command' }, why: 'To look around', detail: 'ls', where: '/work', picks: ['once', 'always', 'deny'] },
      { id: 'b', type: 'approval', kind: 'file', title: { say: 'ask.file' }, detail: 'ls', picks: ['once', 'deny'] },
      { id: 'c', type: 'approval', kind: 'app', title: { say: 'ask.app', with: { name: 'Notes' } }, detail: 'ls', picks: ['once', 'always', 'deny'] },
      { id: 'd', type: 'approval', kind: 'site', title: { say: 'ask.network' }, detail: 'ls', picks: ['once', 'always', 'deny'] },
      { id: 'e', type: 'approval', kind: 'app', until: 5, title: 'Post it?', why: 'To the wall', detail: '{"a":1}', picks: ['once', 'always', 'deny'] },
    ]);
  });
});

it('belongs to the conversation that shows it', () => {
  const group = groupOf([
    session('one'),
    session('one', { key: 'talk', kind: 'direct' }),
    session('one', { key: 'child', kind: 'subagent', parentSessionKey: 'talk' }),
    session('one', { key: 'grandchild', kind: 'subagent', parentSessionKey: 'child' }),
    session('one', { key: 'agent:main:telegram:1', kind: 'direct' }),
    session('one', { key: 'agent:main:dashboard:new', kind: 'direct', parentSessionKey: MAIN }),
    session('one', { key: 'agent:codex:acp:1', kind: 'direct', subAgent: true, parentSessionKey: 'agent:main:dashboard:new' }),
    session('one', { key: 'hermes-helper', kind: 'direct', subAgent: true }),
  ]);
  const owners: Array<[Parameters<typeof ownerOf>[0], string]> = [
    [{ session: 'talk' }, 'talk'],
    [{ session: 'child' }, 'talk'],
    [{ session: 'grandchild' }, 'talk'],
    [{ session: 'agent:main:subagent:new' }, MAIN],
    [{ session: 'agent:main:dashboard:new' }, 'agent:main:dashboard:new'],
    [{ session: 'agent:codex:acp:1' }, 'agent:main:dashboard:new'],
    [{ session: 'hermes-helper' }, MAIN],
    [{ session: 'agent:main:telegram:1:subagent:new' }, 'agent:main:telegram:1'],
    [{ session: 'agent:main:cron:job:run:7' }, 'agent:main:cron:job'],
    [{ agentId: 'second' }, 'agent:second:main'],
    [{}, MAIN],
    [{ session: 'not-listed-yet' }, 'not-listed-yet'],
  ];
  expect(owners.map(([entry]) => ownerOf(entry, group))).toEqual(owners.map(([, owner]) => owner));
});

describe('the requests of a connection', () => {
  it('are read after every new socket, for all conversations at once where the backend can', async () => {
    const { approvals, asks, lists, shown, state } = setUp([
      session('one'), session('one', { key: 'busy', kind: 'direct', hasActiveRun: true }),
      session('one', { key: 'asks', kind: 'direct', attention: 'input' }), session('one', { key: 'still', kind: 'direct' }),
    ]);
    lists.of.mockImplementation(async (key) => key === 'asks' ? [{ sessionKey: key, question: question('q1') }] : []);
    approvals.mockResolvedValue([{ sessionKey: '', approval: command('a1') }]);
    asks.connected();
    await flush();
    expect(shown()).toEqual({ asks: ['q1'], [MAIN]: ['a1'] });
    expect(lists.of.mock.calls.map(([key]) => key).sort()).toEqual(['asks', 'busy']);
    expect(approvals).toHaveBeenCalledTimes(1);
    state.generation = 2;
    lists.of.mockResolvedValue([]);
    approvals.mockResolvedValue([]);
    asks.connected();
    expect(shown()).toEqual({});
    await flush();
    expect(shown()).toEqual({});
  });

  it('keep what was asked and answered while the list was on its way', async () => {
    const { approvals, asks, shown } = setUp();
    let answer!: (rows: unknown[]) => void;
    approvals.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    asks.connected();
    await flush();
    asks.observe({ type: 'approval_requested', sessionKey: MAIN, approval: command('new') });
    asks.observe({ type: 'approval_resolved', approvalId: 'old', decision: 'deny' });
    answer([{ sessionKey: MAIN, approval: command('old') }, { sessionKey: MAIN, approval: command('kept') }]);
    await flush();
    expect(shown()).toEqual({ [MAIN]: ['new', 'kept'] });
  });

  it('are none for a connection without a list', () => {
    const { shown, state } = setUp();
    state.group = undefined;
    expect(shown()).toEqual({});
  });

  it('end with their time, and are asked for again when a read failed', async () => {
    const { approvals, asks, changed, shown } = setUp();
    approvals.mockRejectedValueOnce(new Error('busy'));
    asks.connected();
    asks.observe({ type: 'question_requested', sessionKey: MAIN, question: question('q1', { expiresAtMs: Date.now() + 5_000 }) });
    await flush();
    expect(shown()).toEqual({ [MAIN]: ['q1'] });
    changed.mockClear();
    jest.advanceTimersByTime(5_000);
    expect(shown()).toEqual({});
    expect(changed).toHaveBeenCalled();
    approvals.mockResolvedValue([{ sessionKey: MAIN, approval: command('a1') }]);
    jest.advanceTimersByTime(5_000);
    await flush();
    expect(shown()).toEqual({ [MAIN]: ['a1'] });
    asks.clear();
  });

  it('are read again when a conversation waits or stops waiting, and never because of anything else', async () => {
    const { approvals, asks, lists, shown, state } = setUp();
    asks.connected();
    await flush();
    lists.of.mockClear();
    approvals.mockClear();
    state.group = groupOf([session('one', { updatedAt: 90, preview: 'more' })]);
    asks.follow();
    await flush();
    expect([lists.of.mock.calls.length, approvals.mock.calls.length]).toEqual([0, 0]);
    lists.of.mockResolvedValue([{ sessionKey: MAIN, question: question('q1') }]);
    state.group = groupOf([session('one', { attention: 'input' })]);
    asks.follow();
    await flush();
    expect(shown()).toEqual({ [MAIN]: ['q1'] });
    // Answered on the computer.
    lists.of.mockResolvedValue([]);
    state.group = groupOf([session('one')]);
    asks.follow();
    await flush();
    expect(shown()).toEqual({});
  });

  it('of an old socket never reach a new one', async () => {
    const { approvals, asks, shown, state } = setUp();
    let late!: (rows: unknown[]) => void;
    approvals.mockImplementationOnce(() => new Promise((resolve) => { late = resolve; }));
    asks.connected();
    await flush();
    state.generation = 2;
    approvals.mockResolvedValue([{ sessionKey: MAIN, approval: command('new') }]);
    asks.connected();
    await flush();
    late([{ sessionKey: MAIN, approval: command('old') }]);
    await flush();
    expect(shown()).toEqual({ [MAIN]: ['new'] });
  });
});
