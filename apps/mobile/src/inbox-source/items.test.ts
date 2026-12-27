import type { AgentDescriptor, BackendKind, SessionDescriptor } from '@clawket/agent-protocol';
import type { Access, Ask, Item } from '@clawket/inbox';

import { aggregateRoster } from '../connection/registry/roster-cache';
import type { SessionWatermarks } from '../connection/registry/unread-watermarks';
import { sourceIdOf } from './ids';
import { ItemTable, type ListInputs, type Verdict } from './items';

const ID = 'conn-1';
const FULL: Access = { full: true, canAdd: true, rules: [] };
const BACKENDS: readonly BackendKind[] = ['openclaw', 'hermes', 'local-model', 'pi', 'codex', 'claude-code', 'deepseek-harness'];
const SESSIONS_FIRST: readonly BackendKind[] = ['codex', 'claude-code', 'pi', 'deepseek-harness'];
const MAIN = 'agent:main:main';

const agent = (backendKind: BackendKind): AgentDescriptor => SESSIONS_FIRST.includes(backendKind)
  // Pi's Bridge says nothing of `entryMode` and names its first conversation.
  ? { connectionId: ID, agentId: backendKind, name: 'Computer', isMain: true, ...(backendKind === 'pi' ? { mainSessionKey: 'first' } : { mainSessionKey: '', entryMode: 'sessions' }) }
  : { connectionId: ID, agentId: 'main', name: 'Mira', isMain: true, mainSessionKey: MAIN };

const row = (backendKind: BackendKind, patch: Partial<SessionDescriptor> = {}): SessionDescriptor => ({
  connectionId: ID,
  agentId: agent(backendKind).agentId,
  key: 'talk',
  kind: 'direct',
  title: 'Plan the garden',
  updatedAt: 1_000,
  lastActivityAt: 1_000,
  preview: 'Shall I water the roses?',
  hasActiveRun: false,
  attention: null,
  allowedActions: { rename: true, reset: true, delete: true, pin: true },
  ...patch,
} as SessionDescriptor);

const question: Ask = {
  id: 'q1', type: 'question', fields: [{ id: 'value', title: 'Which bed?', kind: 'text', options: [], custom: false }],
};
const approval: Ask = { id: 'a1', type: 'approval', title: { say: 'ask.command' }, detail: 'ls', kind: 'command', picks: ['once', 'deny'] };

function inputs(backendKind: BackendKind, sessions: SessionDescriptor[], patch: Partial<ListInputs> = {}, watermarks?: SessionWatermarks): ListInputs {
  const [group] = aggregateRoster([{
    connection: { id: ID, backendKind, transportKind: 'relay', label: 'Studio', createdAt: 1, isFreeSlot: true },
    agents: [agent(backendKind)],
    sessions,
    source: 'live',
    syncedAt: 5_000,
    // Everything is read, unless a test says otherwise.
    watermarks: watermarks ?? Object.fromEntries(sessions.map(({ key }) => [key, 1e12])),
  }], ID);
  return {
    source: sourceIdOf(ID),
    agent: backendKind,
    group,
    current: true,
    support: { questions: true, approvals: true, branches: ['codex', 'claude-code', 'pi'].includes(backendKind) },
    may: ['rename', 'reset', 'remove'],
    pins: new Map(),
    put: {},
    since: 0,
    access: FULL,
    asks: new Map(),
    runs: new Map(),
    ended: new Map(),
    failed: new Map(),
    verdicts: new Map(),
    saidAt: new Map(),
    queued: () => 0,
    ...patch,
  };
}

const read = (...args: Parameters<typeof inputs>) => new ItemTable().read(inputs(...args));
const only = (backendKind: BackendKind, session: Partial<SessionDescriptor>, patch: Partial<ListInputs> = {}, watermarks?: SessionWatermarks): Item => {
  const items = read(backendKind, [row(backendKind, session)], patch, watermarks);
  const item = items.get(`${backendKind}:${session.key ?? 'talk'}`);
  if (!item) throw new Error(`${backendKind} lists no such row: ${[...items.keys()].join(', ')}`);
  return item;
};
const verdict = (state: Verdict['state'], line: string, until = 60_000): Verdict => ({ state, line, until });

describe.each(BACKENDS)('the rows of %s', (backendKind) => {
  it('draws a conversation nobody has opened from what the list and the live events say', () => {
    // What a row of this Agent's own program needs, to take a message from here.
    const open = { source: 'native', canContinue: true } as const;
    expect({
      question: pick(only(backendKind, open, { asks: new Map([['talk', [question]]]) })),
      approval: pick(only(backendKind, open, { asks: new Map([['talk', [approval]]]) })),
      waiting: pick(only(backendKind, { ...open, attention: 'input' })),
      failed: pick(only(backendKind, open, { failed: new Map([['talk', verdict('stuck', 'No credit')]]) })),
      running: pick(only(backendKind, { ...open, hasActiveRun: true })),
      seenRunning: pick(only(backendKind, open, { runs: new Map([['talk', 'Reading notes.md']]) })),
      judged: pick(only(backendKind, open, { verdicts: new Map([['talk', verdict('ask', 'Which bed first?')]]) })),
      unread: pick(only(backendKind, open, {}, { talk: 1 })),
      read: pick(only(backendKind, open)),
      saved: pick(only(backendKind, { ...open, attention: 'approval', hasActiveRun: true }, { current: false }, { talk: 1 })),
    }).toEqual({
      question: ['ask', 'Which bed?', true],
      approval: ['allow', { say: 'ask.command' }, true],
      waiting: ['ask', { say: 'state.ask' }, true],
      failed: ['stuck', 'No credit', true],
      running: ['run', { say: 'doing.thinking' }, false],
      seenRunning: ['run', 'Reading notes.md', false],
      judged: ['ask', 'Which bed first?', true],
      unread: ['done', 'Shall I water the roses?', false],
      read: ['idle', 'Shall I water the roses?', false],
      saved: ['idle', 'Shall I water the roses?', false],
    });
  });

  it('never makes a preview the user\'s turn, whatever it says', () => {
    const items = ['Shall I go on?', 'Error: failed', 'Please answer: A or B?'].map((preview) => only(backendKind, { preview }));
    expect(items.map(({ state, mine, line }) => [state, mine, line])).toEqual([
      ['idle', false, 'Shall I go on?'], ['idle', false, 'Error: failed'], ['idle', false, 'Please answer: A or B?'],
    ]);
  });

  it('tells nothing of a locked conversation but its title and time', () => {
    const locked = only(backendKind, { attention: 'approval', hasActiveRun: true, project: { id: 'p', name: 'Secret folder', path: '/work/secret', available: true } }, {
      access: { full: false, canAdd: false, rules: [] },
      asks: new Map([['talk', [approval]]]),
      runs: new Map([['talk', 'Reading notes.md']]),
      queued: () => 2,
    }, { talk: 1 });
    expect(locked).toEqual({
      key: `${backendKind}:talk`, agent: backendKind, title: 'Plan the garden', at: 1_000, pinned: false, unread: false,
      state: 'idle', line: '', mine: false,
      place: SESSIONS_FIRST.includes(backendKind) ? { kind: 'none' } : { kind: 'person', id: 'main', name: 'Mira' },
    });
  });
});

const pick = ({ state, line, mine }: Item) => [state, line, mine];

describe('the list of one connection', () => {
  it('always has the standing conversation of an assistant, also before anyone wrote to it', () => {
    for (const backendKind of ['openclaw', 'hermes', 'local-model'] as const) {
      expect(read(backendKind, []).get(`${backendKind}:${MAIN}`)).toMatchObject({
        title: 'Mira', main: true, at: 0, state: 'idle', line: '', mine: false, place: { kind: 'person', id: 'main', name: 'Mira' },
      });
    }
    for (const backendKind of SESSIONS_FIRST) expect(read(backendKind, []).size).toBe(0);
    expect(only('pi', { key: 'first', kind: 'main' })).toMatchObject({ title: 'Plan the garden', place: { kind: 'none' } });
  });

  it('takes the time of a local model from what was said here, because its list tells none', () => {
    const main = { key: MAIN, kind: 'main', updatedAt: null, lastActivityAt: undefined } as const;
    expect(only('local-model', main, { saidAt: new Map([[MAIN, 700]]) }).at).toBe(700);
  });

  it('puts the running reply before a verdict, and a newer message after it', () => {
    const verdicts = new Map([['talk', verdict('ask', 'Which one?', 2_000)]]);
    expect(only('codex', { hasActiveRun: true }, { verdicts }).state).toBe('run');
    expect(only('codex', { lastActivityAt: 2_500 }, { verdicts }).state).toBe('idle');
    // A list read before the run was seen to end does not make it run again.
    expect(only('codex', { hasActiveRun: true }, { verdicts, ended: new Map([['talk', 6_000]]) }).state).toBe('ask');
  });

  it('leaves out what needs no reply until the conversation goes on, but never a live request', () => {
    const verdicts = new Map([['talk', verdict('ask', 'Which one?')]]);
    expect(only('codex', {}, { verdicts, put: { talk: 1_000 } })).toMatchObject({ mine: false, put: true, state: 'ask' });
    expect(only('codex', { lastActivityAt: 1_500 }, { verdicts, put: { talk: 1_000 } })).toMatchObject({ mine: true });
    expect(only('codex', {}, { put: { talk: 1_000 }, asks: new Map([['talk', [question]]]) })).toMatchObject({ mine: true });
    expect(only('codex', {}, { verdicts, since: 3_000 }).mine).toBe(false);
    expect(only('codex', {}, { since: 3_000, asks: new Map([['talk', [question]]]) }).mine).toBe(true);
  });

  it('asks nothing that cannot be answered here', () => {
    // Its own program has it, and only a copy could go on.
    expect(only('codex', { source: 'native', canContinue: false, continuationHolderApp: 'ChatGPT', hasActiveRun: true, attention: 'approval' }))
      .toMatchObject({ state: 'run', line: { say: 'doing.askingInApp', with: { app: 'ChatGPT' } }, mine: false });
    expect(only('codex', { source: 'native', canContinue: false, attention: 'approval' })).toMatchObject({ state: 'idle', mine: false });
    expect(only('codex', { source: 'native', canContinue: false, continuationHolderApp: 'ChatGPT', hasActiveRun: true }))
      .toMatchObject({ state: 'run', line: { say: 'doing.inApp', with: { app: 'ChatGPT' } } });
    expect(only('hermes', { attention: 'approval' }, { support: { questions: false, approvals: false, branches: false } }).mine).toBe(false);
  });

  it('is nobody\'s turn in a channel or a group without a request', () => {
    const verdicts = new Map([['talk', verdict('ask', 'Which one?')]]);
    const group = { kind: 'group', channel: 'feishu' } as const;
    expect(only('openclaw', group, { verdicts })).toMatchObject({ mine: false, via: { id: 'feishu', name: { say: 'name.channel.feishu' } } });
    expect(only('openclaw', group, { asks: new Map([['talk', [approval]]]) }).mine).toBe(true);
    expect(only('openclaw', { kind: 'direct', channel: 'telegram' }, { verdicts })).toMatchObject({ mine: true, via: { name: 'Telegram' } });
  });

  it('shows the runs of one job as one row that is never unread', () => {
    const base = 'agent:main:cron:job-1';
    const items = read('openclaw', [
      row('openclaw', { key: base, kind: 'cron', title: 'Morning report', lastActivityAt: 100 }),
      row('openclaw', { key: `${base}:run:r1`, kind: 'cron', title: '', lastActivityAt: 900, preview: 'Sunny' }),
      row('openclaw', { key: `${base}:run:r2`, kind: 'cron', title: '', lastActivityAt: 800, hasActiveRun: true }),
    ], {}, { [base]: 1, [`${base}:run:r1`]: 1 });
    expect([...items.keys()].filter((key) => key.includes('cron'))).toEqual([`openclaw:${base}`]);
    expect(items.get(`openclaw:${base}`)).toMatchObject({ title: 'Morning report', job: true, at: 900, state: 'run', unread: false, mine: false });
  });

  it('has no row for a sub-agent, an archived conversation or one of another Agent', () => {
    const items = read('openclaw', [
      row('openclaw', { key: 'agent:main:subagent:x', kind: 'subagent' }),
      row('openclaw', { key: 'child', subAgent: true, parentSessionKey: MAIN }),
      row('openclaw', { key: 'old', archived: true }),
      row('openclaw', { key: 'other', agentId: 'someone' }),
    ]);
    expect([...items.keys()]).toEqual([`openclaw:${MAIN}`]);
  });

  it('shows a new conversation under the main one as what it is: a conversation', () => {
    const items = read('openclaw', [row('openclaw', { key: 'agent:main:dashboard:x', title: 'A trip to the sea', parentSessionKey: MAIN })]);
    expect(items.get('openclaw:agent:main:dashboard:x')).toMatchObject({ title: 'A trip to the sea' });
  });

  it('names what has no name, and says where a row offers less than its seat', () => {
    expect(only('codex', { title: 'talk' }).title).toEqual({ say: 'name.untitled' });
    expect(only('codex', {}).may).toBeUndefined();
    expect(only('codex', { allowedActions: { rename: false, reset: true, delete: true, pin: true } }).may).toEqual(['reset', 'remove']);
    expect(only('codex', { allowedActions: { rename: false, reset: false, delete: false, pin: false } }).may).toEqual([]);
  });

  it.each(['openclaw', 'hermes', 'codex'] as const)('identifies native deletion only for a live authorized %s row', (backend) => {
    expect(only(backend, {}).removeKind).toBe('delete');
    expect(only(backend, { allowedActions: { rename: true, reset: true, delete: false, pin: true } }).removeKind).toBeUndefined();
    expect(only(backend, {}, { may: ['reset'] }).removeKind).toBeUndefined();
    expect(only(backend, {}, { current: false }).removeKind).toBeUndefined();
    expect(only(backend, {}, { access: { full: false, canAdd: false, rules: [] } }).removeKind).toBeUndefined();
  });

  it('derives 5,000 rows once, and afterwards only the one that changed', () => {
    const sessions = Array.from({ length: 5_000 }, (_, index) => row('codex', { key: `talk-${index}`, lastActivityAt: index }));
    const table = new ItemTable();
    const before = table.read(inputs('codex', sessions));
    // The registry hands out new copies on every change.
    const next = sessions.map((session, index) => ({ ...session, ...(index === 7 ? { preview: 'New' } : {}) }));
    const began = performance.now();
    const after = table.read(inputs('codex', next));
    const took = performance.now() - began;
    const changed = [...after].filter(([key, item]) => before.get(key) !== item).map(([key]) => key);
    expect(after.size).toBe(5_000);
    expect(changed).toEqual(['codex:talk-7']);
    expect(took).toBeLessThan(500);
    console.info(`5,000 rows read again in ${Math.round(took)} ms, 1 derived`);
  });
});
