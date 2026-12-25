import AsyncStorage from '@react-native-async-storage/async-storage';
import type { AgentAdapter, PromptInput } from '@clawket/agent-protocol';
import { Refused } from '@clawket/inbox';

import { flush, session, started } from '../connection/__fixtures__/live-connections';
import { onSessionReset, resetSessionHistory } from '../connection/session-reset';
import { ManualSessions } from '../services/manual-sessions';
import {
  LINE_LIMIT_MS,
  READY_LIMIT_MS,
  SETTLE_LIMIT_MS,
  SourceBroker,
  type Errand,
  type Loan,
  type Operation,
} from './broker';

const KEY = 'agent:main:main';
const input = (text: string): PromptInput => ({ text, idempotencyKey: `nonce-${text}` });
const send = (text: string): Operation<unknown> => (loan) => {
  const sent = loan.adapter.prompt(KEY, input(text));
  loan.written();
  return sent;
};

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

async function refusal(result: Promise<unknown>): Promise<string> {
  const error = await result.then(() => null, (reason: unknown) => reason);
  expect(error).toBeInstanceOf(Refused);
  return (error as Refused).why.say;
}

async function setUp(options: Parameters<typeof started>[0] = {}) {
  const harness = await started(options);
  const broker = new SourceBroker(harness.coordinator);
  const inUse = () => harness.coordinator.getSnapshot().activeConnectionId;
  const ask = <T>(id: string, operation: Operation<T>, errand: Errand = 'command') => (
    broker.withActive(id, operation, { errand })
  );
  const end = async () => {
    broker.dispose();
    await harness.coordinator.stop();
    // Whatever a test did, only the connection in use was ever written to or read from.
    expect(harness.misplacedWrites).toEqual([]);
  };
  return { ...harness, ask, broker, end, inUse };
}

/** Time moves only when a test says so. */
const fakeTime = () => jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'nextTick'] });
const pass = async (ms: number) => {
  jest.advanceTimersByTime(ms);
  await flush();
};

afterEach(() => {
  jest.useRealTimers();
});

describe('writing through the broker', () => {
  it('writes and loads history only with the connection in use, and returns to the one on screen', async () => {
    const { adaptersOf, ask, broker, created, end, inUse } = await setUp();
    broker.view('alpha', 'user');
    const [beta] = adaptersOf('beta');
    const roles: string[] = [];
    const record: Operation<void> = async (loan) => {
      roles.push(inUse()!);
      expect(loan.adapter.connection.id).toBe('beta');
      await loan.adapter.loadSession(KEY);
      await loan.adapter.prompt(KEY, input('hello'));
    };
    await ask('beta', record);
    await flush();

    expect(roles).toEqual(['beta']);
    expect(beta!.writes).toEqual(['loadSession', 'prompt']);
    expect(adaptersOf('alpha')[0]!.writes).toEqual([]);
    expect(inUse()).toBe('alpha');
    expect(created).toHaveLength(2);
    await end();
  });

  it('runs in the same tick once a live watcher has taken over', async () => {
    fakeTime();
    const { ask, coordinator, end } = await setUp();
    const order: string[] = [];
    const unsubscribe = coordinator.subscribe(() => {
      if (coordinator.getAdapter('beta')) order.push('in use');
    });
    setTimeout(() => order.push('timer'), 0);
    await ask('beta', async ({ adapter, generation }) => {
      order.push('operation');
      expect(adapter.state).toBe('ready');
      expect(generation).toBe(coordinator.generationOf('beta'));
    });
    unsubscribe();
    expect(order.indexOf('operation')).toBeGreaterThan(order.indexOf('in use'));
    expect(order).not.toContain('timer');
    await end();
  });

  it('runs commands for two connections one after the other, stop and answer first', async () => {
    const { ask, end, inUse } = await setUp({ ids: ['alpha', 'beta', 'gamma'] });
    const order: string[] = [];
    const gate = deferred();
    const step = (name: string, wait?: Promise<void>): Operation<void> => async () => {
      order.push(`${name} starts with ${inUse()}`);
      await wait;
      order.push(`${name} ends with ${inUse()}`);
    };
    const all = [
      ask('beta', step('first', gate.promise)),
      ask('gamma', step('delivery'), 'delivery'),
      ask('alpha', step('second')),
      ask('gamma', step('stop'), 'urgent'),
    ];
    await flush();
    expect(order).toEqual(['first starts with beta']);
    gate.resolve();
    await Promise.all(all);

    expect(order).toEqual([
      'first starts with beta', 'first ends with beta',
      'stop starts with gamma', 'stop ends with gamma',
      'second starts with alpha', 'second ends with alpha',
      'delivery starts with gamma', 'delivery ends with gamma',
    ]);
    await end();
  });

  it('moves on once a request is written, while its adapter lives until the answer comes', async () => {
    const ids = ['alpha', 'b', 'c', 'd', 'e', 'f'];
    const { adaptersOf, ask, broker, coordinator, end, inUse } = await setUp({ ids });
    await flush(400);
    broker.view('alpha', 'user');
    const answer = deferred<string>();
    const busy = coordinator.getSnapshot().watchedConnections!.at(-1)!.connectionId;
    const [adapter] = adaptersOf(busy);
    const sent = ask(busy, (loan) => {
      loan.written();
      return answer.promise;
    });
    await flush();
    expect(inUse()).toBe('alpha');

    // Opening the others needs places among the watchers, but never this one.
    for (const id of ids.filter((other) => other !== busy)) {
      broker.view(id, 'user');
      await flush(200);
      expect(inUse()).toBe(id);
    }
    expect(adapter!.calls.disconnect).toBe(0);
    answer.resolve('accepted');
    expect(await sent).toBe('accepted');
    await end();
  });

  it('holds a connection that cannot stay watched until the answer comes, 30 seconds at most', async () => {
    fakeTime();
    const { adaptersOf, ask, broker, coordinator, end, inUse } = await setUp();
    broker.view('alpha', 'user');
    const answer = deferred();
    const answered = ask('beta', (loan) => {
      // In the background a connection that leaves its place is closed.
      coordinator.setAppActive(false);
      loan.written();
      return answer.promise;
    });
    await flush();
    expect(inUse()).toBe('beta');
    answer.resolve();
    await answered;
    coordinator.setAppActive(true);
    await flush();
    expect(inUse()).toBe('alpha');

    const lost = deferred<string>();
    const hanging = ask('beta', () => lost.promise);
    await flush();
    await pass(29_999);
    expect(inUse()).toBe('beta');
    await pass(1);
    expect(inUse()).toBe('alpha');
    // It had started, so the broker never says that nothing was sent.
    lost.resolve('late');
    expect(await hanging).toBe('late');
    expect(adaptersOf('beta')).toHaveLength(1);
    await end();
  });

  it.each([
    ['a prompt', async (adapter: AgentAdapter) => { await adapter.prompt(KEY, input('late')); }],
    ['an answer', (adapter: AgentAdapter) => adapter.questions!.respond(KEY, 'ask-1', { value: 'yes' })],
    ['an approval', (adapter: AgentAdapter) => adapter.management!.approvals!.resolveExec!('ask-1', 'allow-once')],
  ])('lets an operation not send %s once its connection is not in use or it said it was done', async (_name, late) => {
    fakeTime();
    const { adaptersOf, ask, broker, coordinator, created, end, inUse } = await setUp();
    broker.view('alpha', 'user');
    const history = deferred();
    const steps = async (loan: Loan, wait: Promise<void>) => {
      await loan.adapter.loadSession(KEY);
      await wait;
      await late(loan.adapter);
    };
    const outcomes = [
      // Its 30 seconds end while it still waits.
      ask('beta', (loan) => steps(loan, history.promise)),
    ];
    await flush();
    await pass(30_000);
    expect(inUse()).toBe('alpha');
    // Native code takes another connection into use while it still waits.
    outcomes.push(ask('beta', (loan) => steps(loan, history.promise)));
    await flush();
    await coordinator.activate('alpha');
    // It writes after it said that it was done.
    outcomes.push(ask('beta', async (loan) => {
      loan.written();
      await late(loan.adapter);
    }));
    await flush();
    history.resolve();

    for (const outcome of outcomes) {
      const error = await outcome.then(() => null, (reason: unknown) => reason);
      expect(error).toBeInstanceOf(Error);
      // Something may have been sent before, so this must not read as a refusal.
      expect(error).not.toBeInstanceOf(Refused);
    }
    expect(created.flatMap((adapter) => adapter.writes)).toEqual(['loadSession', 'loadSession']);
    expect(adaptersOf('alpha')[0]!.writes).toEqual([]);
    // The same call goes out while the connection is in use.
    await ask('beta', (loan) => late(loan.adapter));
    expect(adaptersOf('beta')[0]!.writes).toHaveLength(3);
    await end();
  });

  it('lends the adapter native screens use, so that what helpers keep for it still counts', async () => {
    const { adaptersOf, ask, coordinator, end } = await setUp();
    const [beta] = adaptersOf('beta');
    await ask('beta', async (loan) => { expect(loan.adapter).toBe(coordinator.getAdapter('beta')); });

    // An open native conversation hears of a reset and drops its old history.
    const retire = jest.fn();
    onSessionReset(beta!, () => ({ isCurrent: () => true, retire }));
    await ask('beta', (loan) => resetSessionHistory(loan.adapter, 'main', KEY));
    expect(beta!.writes).toEqual(['resetSession']);
    expect(retire).toHaveBeenCalledTimes(1);

    // Saving failed on the phone: trying again keeps the conversation that exists already.
    const createSession = jest.fn(async () => session('beta', { key: 'agent:main:new' }));
    Object.assign(beta!, { createSession });
    jest.mocked(AsyncStorage.setItem).mockRejectedValueOnce(new Error('storage full'));
    const create = () => ask('beta', (loan) => ManualSessions.create(loan.adapter, 'main', 'new'));
    await expect(create()).rejects.toThrow('storage full');
    expect((await create()).key).toBe('agent:main:new');
    expect(createSession).toHaveBeenCalledTimes(1);
    await end();
  });

  it('passes the outcome of an operation on, also when it throws at once', async () => {
    const { ask, end } = await setUp();
    const failure = new Error('timed out');
    await expect(ask('beta', () => Promise.reject(failure))).rejects.toBe(failure);
    await expect(ask('beta', () => { throw failure; })).rejects.toBe(failure);
    expect(await ask('beta', async () => 'next')).toBe('next');
    await end();
  });
});

describe('refusing before anything is sent', () => {
  it('leaves a paused, locked, removed or waiting connection as it is', async () => {
    const ids = ['alpha', 'paused', 'locked'];
    const { ask, broker, coordinator, created, end, inUse } = await setUp({ ids, watchable: ['alpha', 'paused'] });
    await coordinator.pauseConnection('paused');
    await flush();
    const before = created.length;
    const operation = jest.fn(async () => undefined);

    for (const errand of ['urgent', 'command', 'delivery'] as const) {
      expect(await refusal(ask('paused', operation, errand))).toBe('error.offline');
      expect(await refusal(ask('locked', operation, errand))).toBe('error.locked');
      expect(await refusal(ask('gone', operation, errand))).toBe('error.offline');
    }
    for (const id of ['paused', 'locked']) {
      broker.view(id, 'user');
      const unpin = broker.pin(id);
      await flush();
      unpin();
      await flush();
    }

    expect(operation).not.toHaveBeenCalled();
    expect(created).toHaveLength(before);
    expect(inUse()).toBe('alpha');
    expect(coordinator.getSnapshot().pausedConnectionIds).toEqual(['paused']);

    // The user resumes it: the conversation is still open, and nothing has to be opened again.
    broker.view('paused', 'user');
    await coordinator.activate('paused');
    expect(await ask('paused', async (loan) => loan.adapter.state)).toBe('ready');
    await end();
  });

  it('refuses a connection that asks for the user while the command waits', async () => {
    const { ask, coordinator, end, inUse, prepare, broker } = await setUp({ reached: ['alpha'] });
    broker.view('alpha', 'user');
    prepare.set('beta', (adapter) => {
      adapter.connectHangs = true;
      setTimeout(() => adapter.emitUpdate({ type: 'pairing_required' }), 0);
    });
    const operation = jest.fn(async () => undefined);
    expect(await refusal(ask('beta', operation))).toBe('error.offline');
    await flush();
    expect(operation).not.toHaveBeenCalled();
    expect(inUse()).toBe('alpha');
    expect(coordinator.standingOf('beta')).toBe('needs-user');
    await end();
  });

  it('looks at route and access again right before it starts', async () => {
    const { ask, broker, coordinator, end } = await setUp();
    const operation = jest.fn(async () => undefined);
    const why = { say: 'route.busyInClawket' };
    await expect(broker.withActive('beta', operation, { errand: 'command', check: () => why }))
      .rejects.toMatchObject({ why });

    const gate = deferred();
    const first = ask('alpha', () => gate.promise);
    const locked = ask('beta', operation);
    await flush();
    coordinator.setWatchableConnections(['alpha']);
    gate.resolve();
    await first;
    expect(await refusal(locked)).toBe('error.locked');
    expect(operation).not.toHaveBeenCalled();
    await end();
  });

  it('waits at launch until the app has said which connections the account may use', async () => {
    const { ask, broker, coordinator, end, inUse } = await setUp({ watchable: null });
    broker.view('alpha', 'page');
    const command = ask('alpha', send('asked'));
    await flush();
    const delivery = ask('alpha', send('queued'), 'delivery');
    const locked = refusal(ask('beta', send('locked'), 'delivery'));
    await flush();
    expect(coordinator.getSnapshot().activeState).toBe('ready');
    expect(coordinator.standingOf('alpha')).toBe('starting');
    // Nothing else happens on this phone that would wake them.
    coordinator.setWatchableConnections(['alpha']);
    await Promise.all([command, delivery]);
    expect(await locked).toBe('error.locked');
    expect(inUse()).toBe('alpha');
    await end();
  });

  it('refuses at once when access ends during the wait', async () => {
    const { adaptersOf, ask, coordinator, end } = await setUp();
    adaptersOf('alpha')[0]!.emitState('reconnecting', 'socket_close');
    const waiting = refusal(ask('alpha', send('asked')));
    await flush();
    coordinator.setWatchableConnections(['beta']);
    expect(await waiting).toBe('error.locked');
    expect(adaptersOf('alpha')[0]!.writes).toEqual([]);
    await end();
  });

  it('waits 10 seconds for a connection to become ready, and never runs the command later', async () => {
    fakeTime();
    const { adaptersOf, ask, broker, end, inUse, prepare } = await setUp({ reached: ['alpha'] });
    broker.view('alpha', 'user');
    prepare.set('beta', (adapter) => { adapter.connectHangs = true; });
    const operation = jest.fn(async () => 'ran');
    const late = refusal(ask('beta', operation));
    await pass(9_999);
    expect(inUse()).toBe('beta');
    await pass(1);
    expect(await late).toBe('error.offline');
    expect(inUse()).toBe('alpha');
    expect(operation).not.toHaveBeenCalled();

    const soon = ask('beta', operation);
    await pass(5_000);
    adaptersOf('beta').at(-1)!.emitState('ready');
    expect(await soon).toBe('ran');
    await end();
  });

  it('takes a command whose time ran out in line out of it', async () => {
    fakeTime();
    const { ask, end } = await setUp();
    const gate = deferred();
    const first = ask('alpha', () => gate.promise);
    const operation = jest.fn(async () => undefined);
    const waiting = refusal(ask('beta', operation));
    await pass(LINE_LIMIT_MS);
    expect(await waiting).toBe('error.offline');
    gate.resolve();
    await first;
    await flush();
    expect(operation).not.toHaveBeenCalled();
    // Line, connecting and the operation together end before the page gives up on the answer.
    expect(LINE_LIMIT_MS + READY_LIMIT_MS + SETTLE_LIMIT_MS).toBeLessThan(60_000);
    await end();
  });

  it.each([
    ['the connection was replaced', async (h: Awaited<ReturnType<typeof setUp>>) => {
      await h.coordinator.updateConnection('beta', { url: 'wss://other.example/ws' });
    }],
    ['the user reconnected it', async (h: Awaited<ReturnType<typeof setUp>>) => {
      await h.coordinator.reconnectConnection('beta');
    }],
    ['native code chose another connection', async (h: Awaited<ReturnType<typeof setUp>>) => {
      await h.coordinator.activate('alpha');
    }],
  ])('refuses when %s during the wait', async (_name, change) => {
    const harness = await setUp();
    const { adaptersOf, ask, coordinator, end } = harness;
    await coordinator.activate('beta');
    adaptersOf('beta')[0]!.emitState('reconnecting', 'socket_close');
    const operation = jest.fn(async () => undefined);
    const waiting = refusal(ask('beta', operation));
    await flush();
    const generation = coordinator.generationOf('beta');
    expect(generation).not.toBeNull();
    await change(harness);
    expect(await waiting).toBe('error.offline');
    expect(coordinator.generationOf('beta')).not.toBe(generation);
    expect(operation).not.toHaveBeenCalled();
    await end();
  });

  it('runs once the lost socket is back within the time', async () => {
    const { adaptersOf, ask, coordinator, end } = await setUp();
    await coordinator.activate('beta');
    const [beta] = adaptersOf('beta');
    beta!.emitState('reconnecting', 'socket_close');
    const sent = ask('beta', send('asked'));
    await flush();
    expect(beta!.writes).toEqual([]);
    beta!.emitState('ready');
    await sent;
    expect(beta!.writes).toEqual(['prompt']);
    await end();
  });
});

describe('where activation belongs', () => {
  it('lets a delivery wait for a native page and a command pass, then comes back to the page', async () => {
    const { adaptersOf, ask, broker, end, inUse } = await setUp({ ids: ['alpha', 'beta', 'gamma'] });
    broker.view('alpha', 'user');
    const unpin = broker.pin('beta');
    await flush();
    expect(inUse()).toBe('beta');

    const waiting = ask('gamma', send('queued'), 'delivery');
    await ask('beta', send('own'), 'delivery');
    await ask('gamma', send('asked'));
    await flush();
    expect(adaptersOf('beta')[0]!.writes).toEqual(['prompt']);
    expect(adaptersOf('gamma')[0]!.writes).toEqual(['prompt']);
    expect(inUse()).toBe('beta');

    unpin();
    unpin();
    await waiting;
    await flush();
    expect(adaptersOf('gamma')[0]!.writes).toEqual(['prompt', 'prompt']);
    expect(inUse()).toBe('alpha');
    await end();
  });

  it('gives activation back after a delivery when nothing is on screen, and keeps it after a command', async () => {
    const { ask, end, inUse } = await setUp({ ids: ['alpha', 'beta', 'gamma'] });
    await Promise.all([
      ask('beta', send('one'), 'delivery'),
      ask('gamma', send('two'), 'delivery'),
      ask('beta', send('three'), 'delivery'),
    ]);
    await flush();
    expect(inUse()).toBe('alpha');
    await ask('beta', send('four'));
    await flush();
    expect(inUse()).toBe('beta');
    await end();
  });

  it('leaves a connection that native code has taken into use where it is', async () => {
    const { ask, broker, coordinator, end, inUse } = await setUp({ ids: ['alpha', 'beta', 'gamma'] });
    broker.view('alpha', 'user');
    await flush();
    await coordinator.activate('beta');
    broker.view('alpha', 'page');
    await flush();
    expect(inUse()).toBe('beta');
    broker.view(null, 'user');
    await flush();

    // Chosen during a delivery, it is not given back to where the delivery came from.
    const answer = deferred();
    const delivery = ask('gamma', () => answer.promise, 'delivery');
    await flush();
    await coordinator.activate('alpha');
    answer.resolve();
    await delivery;
    await flush();
    expect(inUse()).toBe('alpha');
    await end();
  });

  it('connects what the user opened again when a command came between', async () => {
    const { adaptersOf, ask, broker, end, inUse, prepare } = await setUp({ ids: ['alpha', 'fresh'], reached: ['alpha'] });
    prepare.set('fresh', (adapter) => {
      adapter.connectHangs = true;
      prepare.delete('fresh');
    });
    broker.view('fresh', 'user');
    await flush();
    expect(inUse()).toBe('fresh');
    await ask('alpha', send('stop'), 'urgent');
    await flush();
    expect(inUse()).toBe('fresh');
    expect(adaptersOf('fresh').map((adapter) => adapter.state)).toEqual(['idle', 'ready']);
    await end();
  });

  it.each([
    ['the user opens on screen', ({ broker }: Awaited<ReturnType<typeof setUp>>) => broker.view('fresh', 'user')],
    ['native code opens', ({ coordinator }: Awaited<ReturnType<typeof setUp>>) => { void coordinator.activate('fresh'); }],
  ])('lets a waiting delivery not come before a connection that %s', async (_name, open) => {
    const harness = await setUp({ ids: ['alpha', 'fresh', 'gamma'], reached: ['alpha', 'gamma'] });
    const { adaptersOf, ask, broker, coordinator, end, inUse, prepare } = harness;
    prepare.set('fresh', (adapter) => { adapter.connectHangs = true; });
    const order: Array<string | null> = [];
    coordinator.subscribe(() => { if (order.at(-1) !== inUse()) order.push(inUse()); });
    broker.view('alpha', 'user');
    await flush();
    adaptersOf('alpha')[0]!.emitState('reconnecting', 'socket_close');
    const [gamma] = adaptersOf('gamma');
    const delivery = ask('gamma', send('queued'), 'delivery');
    await flush();
    expect(gamma!.writes).toEqual([]);

    open(harness);
    await flush();
    expect(inUse()).toBe('fresh');
    expect(adaptersOf('fresh')).toHaveLength(1);
    expect(gamma!.writes).toEqual([]);
    adaptersOf('fresh')[0]!.emitState('ready');
    await delivery;
    await flush();
    expect(gamma!.writes).toEqual(['prompt']);
    // It goes back to where the delivery found it, also when that is not the conversation on screen.
    expect(order).toEqual(['alpha', 'fresh', 'gamma', 'fresh']);
    expect(adaptersOf('fresh')).toHaveLength(1);
    await end();
  });

  it('follows the user who opens a conversation while a delivery takes over', async () => {
    const { adaptersOf, ask, broker, end, inUse } = await setUp({ ids: ['alpha', 'beta', 'gamma'] });
    broker.view('alpha', 'user');
    await flush();
    const delivery = ask('gamma', send('queued'), 'delivery');
    broker.view('beta', 'user');
    await delivery;
    await flush();
    expect(adaptersOf('gamma')[0]!.writes).toEqual(['prompt']);
    expect(inUse()).toBe('beta');
    await end();
  });

  it('lets a waiting delivery not come between the user and a reconnect', async () => {
    const { adaptersOf, ask, broker, coordinator, end, inUse } = await setUp({ ids: ['alpha', 'gamma'] });
    broker.view('alpha', 'user');
    await flush();
    adaptersOf('alpha')[0]!.emitState('reconnecting', 'socket_close');
    const during: Array<string | null> = [];
    const delivery = ask('gamma', send('queued'), 'delivery');
    const unsubscribe = coordinator.subscribe(() => { during.push(inUse()); });
    await coordinator.reconnectConnection('alpha');
    unsubscribe();
    expect(new Set(during)).toEqual(new Set(['alpha']));
    expect(adaptersOf('alpha')).toHaveLength(2);
    // Nothing else happens on this phone that would wake it.
    await delivery;
    await flush();
    expect(adaptersOf('gamma')[0]!.writes).toEqual(['prompt']);
    expect(inUse()).toBe('alpha');
    expect(adaptersOf('alpha')).toHaveLength(2);
    await end();
  });

  it.each([
    ['is paused', async ({ coordinator }: Awaited<ReturnType<typeof setUp>>) => {
      await coordinator.pauseConnection('alpha');
    }],
    ['could not even be tried', async ({ coordinator, prepare }: Awaited<ReturnType<typeof setUp>>) => {
      prepare.set('alpha', () => { throw new Error('no credentials'); });
      await coordinator.reconnectConnection('alpha');
    }],
  ])('delivers past a connection that %s', async (_name, change) => {
    const harness = await setUp();
    const { adaptersOf, ask, coordinator, end } = harness;
    const [beta] = adaptersOf('beta');
    adaptersOf('alpha')[0]!.emitState('reconnecting', 'socket_close');
    const delivery = ask('beta', send('queued'), 'delivery');
    await flush();
    expect(beta!.writes).toEqual([]);
    await change(harness);
    await delivery;
    expect(beta!.writes).toEqual(['prompt']);
    expect(coordinator.getSnapshot().activeConnectionId).toBe('beta');
    await end();
  });

  it('keeps the sockets of a waiting delivery and of the screen when more are usable than can be watched', async () => {
    const ids = ['alpha', 'b', 'c', 'd', 'e', 'f', 'g'];
    let tick = 50;
    // Time passes, so the connections used last would push the others out.
    const { adaptersOf, ask, broker, coordinator, end, inUse } = await setUp({ ids, now: () => tick += 1 });
    await flush(400);
    const [viewed, target] = coordinator.getSnapshot().watchedConnections!.map(({ connectionId }) => connectionId);
    broker.view(viewed!, 'user');
    await flush();
    const unpin = broker.pin('alpha');
    await flush();
    const delivery = ask(target!, send('queued'), 'delivery');
    for (const id of ids.filter((other) => other !== viewed && other !== target && other !== 'alpha')) {
      await ask(id, send('asked'));
      await flush(200);
      expect(inUse()).toBe('alpha');
    }
    expect(adaptersOf(target!)[0]!.writes).toEqual([]);
    unpin();
    await delivery;
    await flush();
    expect(adaptersOf(target!)[0]!.writes).toEqual(['prompt']);
    expect(inUse()).toBe(viewed);
    expect([viewed, target].map((id) => adaptersOf(id!).map((adapter) => adapter.calls.connect))).toEqual([[1], [1]]);
    await end();
  });

  it('keeps the socket of a delivery that came while a command was running', async () => {
    const ids = ['alpha', 'b', 'c', 'd', 'e', 'f', 'g'];
    const { adaptersOf, ask, coordinator, end } = await setUp({ ids });
    await flush(400);
    const target = coordinator.getSnapshot().watchedConnections!.at(-1)!.connectionId;
    const answer = deferred();
    const command = ask('alpha', () => answer.promise);
    const delivery = ask(target, send('queued'), 'delivery');
    for (const id of ids.filter((other) => other !== target && other !== 'alpha')) {
      await coordinator.activate(id);
      await flush(200);
    }
    answer.resolve();
    await Promise.all([command, delivery]);
    expect(adaptersOf(target).map((adapter) => [adapter.calls.connect, adapter.writes])).toEqual([[1, ['prompt']]]);
    await end();
  });

  it('delivers past a connection only when that one stays open or is given up and off screen', async () => {
    fakeTime();
    const { adaptersOf, ask, broker, coordinator, end, inUse } = await setUp();
    const [alpha] = adaptersOf('alpha');
    broker.view('alpha', 'user');
    await flush();
    alpha!.emitState('reconnecting', 'socket_close');
    const delivery = ask('beta', send('queued'), 'delivery');
    await flush();
    expect(adaptersOf('beta')[0]!.writes).toEqual([]);

    // Given up, but the user is looking at it.
    await pass(20_000);
    expect(coordinator.getSnapshot().recoveryFailed).toBe(true);
    expect(adaptersOf('beta')[0]!.writes).toEqual([]);
    broker.view(null, 'user');
    await delivery;
    expect(adaptersOf('beta')[0]!.writes).toEqual(['prompt']);
    expect(inUse()).toBe('beta');
    await end();
  });

  it('lets a delivery wait until its own connection is open again', async () => {
    const { adaptersOf, ask, end } = await setUp();
    const [beta] = adaptersOf('beta');
    beta!.emitState('reconnecting', 'socket_close');
    const delivery = ask('beta', send('queued'), 'delivery');
    await flush();
    expect(beta!.writes).toEqual([]);
    beta!.emitState('ready');
    await delivery;
    expect(beta!.writes).toEqual(['prompt']);
    expect(beta!.calls.connect).toBe(1);
    await end();
  });
});

describe('Claude Code starts only when the user does something', () => {
  const claude = { mine: 'claude-code' } as const;
  const ids = ['alpha', 'mine', 'gamma'];

  it('is not reached by observing, a restored page, deliveries elsewhere or the way back', async () => {
    const { adaptersOf, ask, broker, coordinator, end, inUse } = await setUp({ ids, backends: claude });
    const [mine] = adaptersOf('mine');
    const before = [...mine!.contacts];
    const heard: string[] = [];
    coordinator.observe('mine', ({ update }) => heard.push(update.type));

    broker.view('mine', 'page');
    await flush();
    expect(inUse()).toBe('mine');
    for (let round = 0; round < 5; round += 1) {
      await ask('gamma', send('queued'), 'delivery');
      await ask('alpha', send('asked'));
      broker.view('mine', 'page');
      await flush();
      expect(inUse()).toBe('mine');
    }
    mine!.emitUpdate({ type: 'run_started', sessionKey: KEY, runId: 'run-1' });
    expect(heard).toEqual(['run_started']);
    expect(mine!.contacts).toEqual(before);

    // A message the user queued goes out with one request and nothing around it.
    broker.view('alpha', 'user');
    await ask('mine', send('queued'), 'delivery');
    await flush();
    expect(mine!.contacts).toEqual([...before, 'prompt']);
    await end();
  });

  it('gets exactly the one request of a stop or an answer when its socket is open', async () => {
    const { adaptersOf, ask, broker, end, inUse } = await setUp({ ids, backends: claude });
    const [mine] = adaptersOf('mine');
    const before = [...mine!.contacts];
    const stop: Operation<void> = (loan) => loan.adapter.cancel(KEY);
    const answer: Operation<void> = (loan) => loan.adapter.questions!.respond(KEY, 'ask-1', { value: 'yes' });
    broker.view('alpha', 'user');
    await ask('mine', stop, 'urgent');
    await flush();
    await ask('mine', answer, 'urgent');
    await flush();
    expect(inUse()).toBe('alpha');
    expect(mine!.contacts).toEqual([...before, 'cancel', 'questions.respond']);

    // The user opens it, which reads its list and checks the socket, as in 3.x.
    broker.view('mine', 'user');
    await flush();
    const opened = [...mine!.contacts];
    expect(opened.slice(before.length + 2).sort()).toEqual(['listAgents', 'listSessions', 'probe']);
    // Stopping the conversation on screen while a delivery is out elsewhere costs no more.
    const sent = deferred();
    const delivery = ask('gamma', () => sent.promise, 'delivery');
    await flush();
    expect(inUse()).toBe('gamma');
    const stopped = ask('mine', stop, 'urgent');
    sent.resolve();
    await Promise.all([delivery, stopped]);
    await flush();
    expect(mine!.contacts).toEqual([...opened, 'cancel']);
    expect(inUse()).toBe('mine');
    await end();
  });

  it('is opened, not only swapped in, by a command that comes before the opening itself', async () => {
    const { adaptersOf, ask, broker, end, inUse } = await setUp({ ids, backends: claude });
    const [mine] = adaptersOf('mine');
    const before = mine!.contacts.length;
    const gate = deferred();
    const first = ask('gamma', () => gate.promise);
    broker.view('mine', 'user');
    const read = ask('mine', async (loan) => { await loan.adapter.loadSession(KEY); });
    gate.resolve();
    await Promise.all([first, read]);
    await flush();
    expect(mine!.contacts.slice(before).sort()).toEqual(['listAgents', 'listSessions', 'loadSession', 'probe']);
    expect(inUse()).toBe('mine');
    await end();
  });

  it('is opened by the command when its socket is lost during the swap', async () => {
    const { adaptersOf, ask, end } = await setUp({ ids, backends: claude });
    const stopped = ask('mine', (loan) => loan.adapter.cancel(KEY), 'urgent');
    adaptersOf('mine')[0]!.emitState('reconnecting', 'socket_close');
    await stopped;
    expect(adaptersOf('mine').map((adapter) => adapter.writes)).toEqual([[], ['cancel']]);
    await end();
  });

  it('is not connected by a restored page or a delivery', async () => {
    const { adaptersOf, ask, broker, end, inUse } = await setUp({ ids, backends: claude, reached: ['alpha', 'gamma'] });
    broker.view('mine', 'page');
    const delivery = refusal(ask('mine', send('queued'), 'delivery'));
    await ask('gamma', send('asked'));
    await flush();
    expect(adaptersOf('mine')).toHaveLength(0);
    expect(inUse()).toBe('gamma');

    // Only the user's own tap opens it.
    broker.view('mine', 'user');
    await flush();
    expect(adaptersOf('mine')).toHaveLength(1);
    broker.dispose();
    await delivery.catch(() => undefined);
    await end();
  });

  it.each([
    ['on the home page', null],
    ['in an open Claude Code conversation', 'mine'],
  ])('makes no more requests in an hour %s than the 3.x phone', async (_name, viewed) => {
    const requests = async (withBroker: boolean): Promise<Record<string, number>> => {
      fakeTime();
      const order = viewed ? ['mine', 'alpha', 'gamma'] : ids;
      const { adaptersOf, ask, broker, coordinator, end } = await setUp({
        ids: order, backends: claude, now: () => Date.now(), rosterRefreshIntervalMs: 30_000,
      });
      if (withBroker) {
        coordinator.observe('mine', () => undefined);
        broker.view(viewed, 'user');
      }
      for (let second = 0; second < 3600; second += 8) {
        if (withBroker) {
          broker.view(viewed, 'page');
          if (second % 200 === 0) await ask('gamma', send('queued'), 'delivery');
        }
        await pass(8_000);
      }
      expect(adaptersOf('mine')).toHaveLength(1);
      expect(adaptersOf('gamma')[0]!.writes).toHaveLength(withBroker ? 18 : 0);
      await end();
      jest.useRealTimers();
      const counts: Record<string, number> = {};
      for (const name of adaptersOf('mine')[0]!.contacts) counts[name] = (counts[name] ?? 0) + 1;
      return counts;
    };
    const today = await requests(false);
    const now = await requests(true);
    expect(today.listSessions).toBeGreaterThan(50);
    // No kind of request that 3.x does not make, and none of them more often.
    expect(Object.keys(now).filter((name) => (now[name] ?? 0) > (today[name] ?? 0))).toEqual([]);
  });
});

it('answers everything still in line when it is disposed', async () => {
  const { ask, broker, end } = await setUp();
  const unpin = broker.pin('alpha');
  const waiting = refusal(ask('beta', send('queued'), 'delivery'));
  await flush();
  broker.dispose();
  expect(await waiting).toBe('error.offline');
  expect(await refusal(ask('alpha', send('late')))).toBe('error.offline');
  unpin();
  await end();
});
