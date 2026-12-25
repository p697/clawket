import { OpenClawReplies } from '@clawket/inbox';
import type { GatewayProtocolEvents } from './types';
import { routeGatewayEvent, type RoutedEventResult } from './events';

type EmittedEvent = {
  event: keyof GatewayProtocolEvents;
  payload: GatewayProtocolEvents[keyof GatewayProtocolEvents];
};

function routeWithResult(event: string, payload: unknown): {
  emitted: EmittedEvent[];
  result: RoutedEventResult;
} {
  const emitted: EmittedEvent[] = [];
  const result = routeGatewayEvent(
    event,
    payload,
    ((name: keyof GatewayProtocolEvents, value: GatewayProtocolEvents[keyof GatewayProtocolEvents]) => {
      emitted.push({ event: name, payload: value });
    }) as never,
    () => 999,
  );
  return { emitted, result };
}

function route(event: string, payload: unknown): EmittedEvent[] {
  return routeWithResult(event, payload).emitted;
}

describe('routeGatewayEvent pairing approvals', () => {
  it.each([
    ['device.pair.requested', 'device'],
    ['node.pair.requested', 'node'],
  ] as const)('normalizes %s without leaking backend-only fields', (event, target) => {
    expect(route(event, {
      requestId: `${target}-request`,
      displayName: 'Work phone',
      platform: 'ios',
      ts: 123,
      publicKey: 'not-forwarded',
      remoteIp: 'not-forwarded',
    })).toEqual([{
      event: 'pairApprovalRequested',
      payload: {
        requestId: `${target}-request`,
        target,
        displayName: 'Work phone',
        platform: 'ios',
        ts: 123,
      },
    }]);
  });

  it('tolerates missing optional request metadata and rejects a missing request id', () => {
    expect(route('node.pair.requested', { requestId: 'node-request' })).toEqual([{
      event: 'pairApprovalRequested',
      payload: {
        requestId: 'node-request',
        target: 'node',
        displayName: null,
        platform: null,
        ts: 999,
      },
    }]);
    expect(route('device.pair.requested', { displayName: 'No id' })).toEqual([]);
  });

  it('routes owner resolutions and returns the device resolution for exact self correlation', () => {
    const device = routeWithResult('device.pair.resolved', {
      requestId: 'device-request',
      deviceId: 'device-1',
      decision: 'approved',
      ts: 321,
    });
    expect(device.emitted).toEqual([{
      event: 'pairApprovalResolved',
      payload: {
        requestId: 'device-request',
        target: 'device',
        decision: 'approved',
        ts: 321,
      },
    }]);
    expect(device.result).toEqual({
      pairingResolution: {
        requestId: 'device-request',
        deviceId: 'device-1',
        decision: 'approved',
      },
    });
    expect(route('node.pair.resolved', {
      requestId: 'node-request',
      decision: 'rejected',
      ts: 654,
    })).toEqual([{
      event: 'pairApprovalResolved',
      payload: {
        requestId: 'node-request',
        target: 'node',
        decision: 'rejected',
        ts: 654,
      },
    }]);
  });
});

describe('background child lifecycle', () => {
  const sessionKey = 'agent:main:subagent:weather';
  const child = { sessionKey, runId: 'weather-run' };

  it('settles an agent-only child and forwards its terminal result without waiting for chat.final', () => {
    const result = routeWithResult('agent', {
      ...child, stream: 'lifecycle', data: { phase: 'end', terminalReply: { disposition: 'visible', text: 'Weather result' } },
    });
    expect(result).toEqual({
      emitted: [
        { event: 'chatFinal', payload: { ...child, message: { role: 'assistant', content: 'Weather result' } } },
        { event: 'sessionsChanged', payload: {} },
      ], result: { terminalSessionChange: true },
    });
    expect(route('agent', { ...child, stream: 'assistant', data: { text: 'Weather result', delta: 'result' } }))
      .toEqual([{ event: 'chatDelta', payload: { ...child, text: 'Weather result' } }]);
  });

  it('distinguishes errors and cancellation from successful completion', () => {
    expect(route('agent', { ...child, stream: 'lifecycle', data: { phase: 'error', error: 'Provider unavailable' } })[0])
      .toEqual({ event: 'chatError', payload: { ...child, message: 'Provider unavailable' } });
    expect(route('agent', { ...child, stream: 'lifecycle', data: { phase: 'end', aborted: true } })[0])
      .toEqual({ event: 'chatAborted', payload: child });
  });

  it('accepts legacy end-only events but does not publish hidden terminal text', () => {
    for (const data of [{ phase: 'end' }, { phase: 'end', terminalReply: { disposition: 'silent', text: 'NO_REPLY' } }]) {
      expect(route('agent', { ...child, stream: 'lifecycle', data })[0]).toEqual({ event: 'chatFinal', payload: child });
    }
    expect(route('agent', { ...child, stream: 'assistant', data: { text: 'NO_REPLY' } })).toEqual([]);
  });

  it('does not settle main conversations, missing identities, or nonterminal finishing phases', () => {
    for (const key of ['agent:main:main', 'hermes:main', undefined]) {
      expect(route('agent', { ...child, sessionKey: key, stream: 'lifecycle', data: { phase: 'end' } })).toEqual([]);
      expect(route('agent', { ...child, sessionKey: key, stream: 'assistant', data: { text: 'Do not duplicate chat text' } })).toEqual([]);
    }
    expect(route('agent', { ...child, stream: 'lifecycle', data: { phase: 'finishing' } })).toEqual([]);
  });
});

describe('a reply that arrives in additions', () => {
  const run = { sessionKey: 'agent:main:main', runId: 'run-1' };
  const other = { sessionKey: 'agent:main:other', runId: 'run-2' };
  const message = (text: string) => ({ role: 'assistant', content: [{ type: 'text', text }], timestamp: 1 });

  function connection() {
    const emitted: EmittedEvent[] = [];
    const replies = new OpenClawReplies();
    const receive = (event: string, payload: object) => routeGatewayEvent(event, payload, ((name: keyof GatewayProtocolEvents, value: never) => {
      emitted.push({ event: name, payload: value });
    }) as never, () => 999, new Set(), replies);
    return { emitted, receive };
  }

  /** The same reply as an older Gateway tells it, and as OpenClaw 2026.10.2 does. */
  function tell(additions: boolean): EmittedEvent[] {
    const { emitted, receive } = connection();
    const said = new Map<string, string>();
    const say = (to: typeof run, added: string, replace = false) => {
      const before = said.get(to.runId);
      const text = replace ? added : `${before ?? ''}${added}`;
      said.set(to.runId, text);
      const whole = !additions || before === undefined || replace;
      receive('chat', {
        ...to, seq: 1, state: 'delta',
        ...(additions ? { deltaText: added, ...(replace ? { replace } : {}) } : {}),
        ...(whole ? { message: message(text) } : {}),
      });
    };
    const agent = (stream: string, data: object) => receive('agent', { ...run, seq: 1, stream, ts: 5, data });
    agent('lifecycle', { phase: 'start' });
    say(run, 'NO');
    say(run, ' problem. I look');
    say(other, 'Another');
    say(run, ' at the roof.');
    agent('item', { itemId: 'msg_1', kind: 'preamble', phase: 'update', progressText: 'Reading the forecast.' });
    agent('tool', { phase: 'start', toolCallId: 'call-1', name: 'exec', args: { command: 'date' } });
    agent('tool', { phase: 'result', toolCallId: 'call-1', name: 'exec', result: 'Friday' });
    say(other, ' chat');
    say(run, '\n\nIt is');
    say(run, 'No problem. It is dry', true);
    say(run, ' today.');
    receive('chat', { ...run, seq: 9, state: 'final', message: message(said.get(run.runId)!) });
    receive('chat', { ...other, seq: 9, state: 'aborted' });
    return emitted;
  }

  it('looks the same as one from an older Gateway, across tools, commentary and other runs', () => {
    const texts = tell(true).flatMap(({ event, payload }) => event === 'chatDelta' ? [(payload as { text: string }).text] : []);
    expect(texts).toEqual([
      'NO problem. I look', 'Another', 'NO problem. I look at the roof.', 'Another chat',
      'NO problem. I look at the roof.\n\nIt is', 'No problem. It is dry', 'No problem. It is dry today.',
    ]);
    expect(tell(true)).toEqual(tell(false));
  });

  it('takes back a text only when a newer Gateway says so', () => {
    const { emitted, receive } = connection();
    const delta = { ...run, state: 'delta' };
    receive('chat', { ...delta, message: message('Draft') });
    receive('chat', { ...delta, message: message('') });
    receive('chat', { ...delta, message: message('Draft') });
    receive('chat', { ...delta, deltaText: '', replace: true, message: message('') });
    receive('chat', { ...delta, deltaText: '', replace: true, message: message('') });
    expect(emitted.map(({ payload }) => (payload as { text: string }).text)).toEqual(['Draft', 'Draft', '']);
  });

  it('reports additions without a beginning instead of showing them, and ignores those after the end', () => {
    const { emitted, receive } = connection();
    const delta = { ...run, state: 'delta' };
    expect(receive('chat', { ...delta, deltaText: ' is dry.' })).toEqual({ headlessReply: run });
    expect(emitted).toEqual([]);
    receive('chat', { ...delta, deltaText: ' Yes.', message: message('The roof is dry. Yes.') });
    expect(receive('chat', { ...delta, deltaText: ' Bye.' })).toEqual({});
    expect(emitted.at(-1)).toEqual({ event: 'chatDelta', payload: { ...run, text: 'The roof is dry. Yes. Bye.' } });
    for (const state of ['final', 'aborted', 'error']) {
      receive('chat', { ...delta, message: message('Whole') });
      receive('chat', { ...run, state });
      const before = emitted.length;
      expect(receive('chat', { ...delta, deltaText: ' late' })).toEqual({});
      expect(emitted).toHaveLength(before);
    }
  });

  it('follows a child run that gets no chat frames', () => {
    const child = { sessionKey: 'agent:main:subagent:weather', runId: 'child', stream: 'assistant' };
    const { emitted, receive } = connection();
    receive('agent', { ...child, data: { text: 'Look', delta: 'Look', itemId: 'one' } });
    receive('agent', { ...child, data: { delta: 'ing', itemId: 'one' } });
    receive('agent', { ...child, stream: 'lifecycle', data: { phase: 'end' } });
    expect(receive('agent', { ...child, data: { delta: ' late', itemId: 'one' } })).toEqual({});
    expect(emitted.slice(0, 2)).toEqual(['Look', 'Looking'].map(text => (
      { event: 'chatDelta', payload: { sessionKey: child.sessionKey, runId: child.runId, text } })));
    expect(emitted.slice(2).map(({ event }) => event)).toEqual(['chatFinal', 'sessionsChanged']);
  });

  it('only ever grows a child run that tells its text both ways, over two items', () => {
    const child = { sessionKey: 'agent:main:subagent:weather', runId: 'child' };
    const { emitted, receive } = connection();
    // As Gateway 2026.10.2 sends them: the item first, then the whole run.
    const say = (added: string, itemId: string, whole?: { item: string; run?: string }) => {
      receive('agent', { ...child, stream: 'assistant', data: { delta: added.trimStart(), itemId, ...(whole ? { text: whole.item } : {}) } });
      receive('chat', { ...child, state: 'delta', deltaText: added, ...(whole?.run ? { message: message(whole.run) } : {}) });
    };
    say('Look', 'one', { item: 'Look', run: 'Look' });
    say('\n\nFound', 'two', { item: 'Found' });
    say(' it', 'two');
    say(' here', 'two');
    const texts = emitted.map(({ payload }) => (payload as { text: string }).text);
    expect(texts).toEqual(['Look', 'Look', 'Look\n\nFound', 'Look\n\nFound it', 'Look\n\nFound it here']);
  });
});

describe('commentary progress', () => {
  const run = { sessionKey: 'agent:main:main', runId: 'run-1' };
  const preamble = (data: Record<string, unknown>) => route('agent', {
    ...run, stream: 'item', data: { itemId: 'msg_1', kind: 'preamble', title: 'Preamble', source: 'codex-app-server', ...data },
  });

  it('forwards each commentary item with its whole text so far', () => {
    expect(preamble({ phase: 'update', progressText: 'Checking the folder.' }))
      .toEqual([{ event: 'chatCommentary', payload: { ...run, itemId: 'msg_1', text: 'Checking the folder.' } }]);
    expect(preamble({ phase: 'end', progressText: 'Checking the folder.\n\nThen the date.' }))
      .toEqual([{ event: 'chatCommentary', payload: { ...run, itemId: 'msg_1', text: 'Checking the folder.\n\nThen the date.' } }]);
  });

  it('ignores answer candidates, other phases, incomplete items and silent replies', () => {
    expect(preamble({ kind: 'answer_candidate', status: 'candidate', phase: 'update', progressText: 'Done.' })).toEqual([]);
    expect(preamble({ phase: 'start', progressText: 'Checking.' })).toEqual([]);
    expect(preamble({ phase: 'update', itemId: undefined, progressText: 'Checking.' })).toEqual([]);
    expect(preamble({ phase: 'update', progressText: '' })).toEqual([]);
    expect(preamble({ phase: 'update', progressText: 'NO_REPLY' })).toEqual([]);
    expect(route('agent', { runId: 'run-1', stream: 'item', data: { itemId: 'msg_1', kind: 'preamble', phase: 'update', progressText: 'Checking.' } })).toEqual([]);
    expect(route('agent', { ...run, stream: 'item' })).toEqual([]);
  });
});

describe('heartbeats', () => {
  const run = { sessionKey: 'agent:main:main', runId: 'heartbeat-1' };

  /** Everything one connection emits for these frames, in order. */
  function replay(...frames: Array<[event: string, payload: unknown]>): EmittedEvent[] {
    const emitted: EmittedEvent[] = [];
    const heartbeatRuns = new Set<string>();
    for (const [event, payload] of frames) {
      routeGatewayEvent(event, payload, ((name: keyof GatewayProtocolEvents, value: never) => {
        emitted.push({ event: name, payload: value });
      }) as never, () => 999, heartbeatRuns);
    }
    return emitted;
  }
  const agent = (stream: string, data: object): [string, unknown] => ['agent', { ...run, isHeartbeat: true, stream, data }];
  const chat = (payload: object): [string, unknown] => ['chat', { ...run, ...payload }];
  const start = agent('lifecycle', { phase: 'start', startedAt: 900 });
  const end = agent('lifecycle', { phase: 'end' });
  const activity = { event: 'heartbeatActivity', payload: run };
  const finished = [{ event: 'heartbeatFinished', payload: run }, { event: 'sessionsChanged', payload: {} }];

  it.each([
    ['a silent final', { state: 'final' }],
    ['a final that only says it is silent', { state: 'final', message: { role: 'assistant', content: [{ type: 'text', text: 'NO_REPLY' }] } }],
    ['a final with thoughts only', { state: 'final', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'Nothing new.' }] } }],
    ['an abort', { state: 'aborted' }],
    ['an error', { state: 'error', errorMessage: 'The model is unavailable.' }],
  ])('starts and ends without a run, ending in %s', (_name, terminal) => {
    expect(replay(
      start,
      agent('tool', { phase: 'start', toolCallId: 'call-1', name: 'exec' }),
      agent('item', { itemId: 'msg-1', kind: 'preamble', phase: 'update', progressText: 'Looking around.' }),
      agent('compaction', { phase: 'start' }),
      chat({ state: 'delta', message: { role: 'assistant', content: [{ type: 'text', text: 'All quiet' }] } }),
      end,
      chat(terminal),
    )).toEqual([activity, activity, activity, activity, activity, ...finished]);
  });

  it('delivers what a heartbeat has to say', () => {
    for (const message of [
      { role: 'assistant', content: [{ type: 'text', text: 'The disk is almost full.' }] },
      { role: 'assistant', content: [{ type: 'image' }] },
    ]) {
      expect(replay(start, end, chat({ state: 'final', message }))).toEqual([
        activity, activity, { event: 'heartbeatFinished', payload: { ...run, message } }, finished[1],
      ]);
      expect(replay(start, end, chat({ state: 'aborted', message }))).toEqual([activity, activity, ...finished]);
    }
  });

  it('still asks for an approval or an answer raised during one', () => {
    const exec = { id: 'approval-1', request: { command: 'df -h', runId: run.runId, sessionKey: run.sessionKey }, createdAtMs: 1, expiresAtMs: 2 };
    const question = { id: 'question-1', questions: [], runId: run.runId, status: 'pending' };
    expect(replay(start, ['exec.approval.requested', exec], ['question.requested', question], end, chat({ state: 'final' }))).toEqual([
      activity,
      { event: 'execApprovalRequested', payload: exec },
      { event: 'questionRequested', payload: { record: question } },
      activity,
      ...finished,
    ]);
  });

  it('leaves other runs alone, and a later run that takes the same ID', () => {
    const other = { sessionKey: run.sessionKey, runId: 'run-1', stream: 'lifecycle', data: { phase: 'start', startedAt: 900 } };
    expect(replay(start, ['agent', other])).toEqual([activity, expect.objectContaining({ event: 'chatRunStart' })]);
    expect(replay(start, ['agent', { ...other, isHeartbeat: false }])).toEqual([activity, expect.objectContaining({ event: 'chatRunStart' })]);
    expect(replay(start, chat({ state: 'final' }), chat({ state: 'aborted' }))).toEqual([
      activity,
      ...finished,
      expect.objectContaining({ event: 'chatAborted' }),
      { event: 'sessionsChanged', payload: {} },
    ]);
  });

  it('remembers a bounded number of heartbeats that never finished', () => {
    const heartbeatRuns = new Set<string>();
    for (let index = 0; index < 100; index += 1) {
      routeGatewayEvent('agent', { ...run, runId: `heartbeat-${index}`, isHeartbeat: true }, (() => undefined) as never, () => 999, heartbeatRuns);
    }
    expect(heartbeatRuns.size).toBe(64);
    expect(heartbeatRuns.has('heartbeat-99')).toBe(true);
  });
});

describe('plugin approvals and questions', () => {
  it('hands requests over as they came and settles them by ID', () => {
    const record = { id: 'plugin:1', request: { title: 'Send mail' }, createdAtMs: 1, expiresAtMs: 2 };
    expect(route('plugin.approval.requested', record)).toEqual([{ event: 'pluginApprovalRequested', payload: { record } }]);
    expect(route('question.requested', { id: 'question-1' })).toEqual([{ event: 'questionRequested', payload: { record: { id: 'question-1' } } }]);
    expect(route('plugin.approval.resolved', { id: 'plugin:1', decision: 'deny', resolvedBy: 'somebody', ts: 3 }))
      .toEqual([{ event: 'pluginApprovalResolved', payload: { id: 'plugin:1', decision: 'deny' } }]);
    expect(route('plugin.approval.resolved', { id: 'plugin:1', decision: null }))
      .toEqual([{ event: 'pluginApprovalResolved', payload: { id: 'plugin:1', decision: 'expired' } }]);
    expect(route('question.resolved', { id: 'question-1', status: 'answered', answers: {} }))
      .toEqual([{ event: 'questionResolved', payload: { id: 'question-1' } }]);
  });

  it('ignores a resolution without an ID', () => {
    for (const payload of [undefined, null, {}, { id: '' }, { id: 7 }]) {
      expect(route('plugin.approval.resolved', payload)).toEqual([]);
      expect(route('question.resolved', payload)).toEqual([]);
    }
  });
});
