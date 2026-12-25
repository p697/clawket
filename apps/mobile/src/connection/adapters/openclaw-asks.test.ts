import type { ConnectionRecord, SessionUpdate } from '@clawket/agent-protocol';
import openClawFixture from '../../../../../tests/compat/fixtures/v1/relay-openclaw/openclaw-v1.json';
import { GatewayClient } from '../protocol';
import { WEB_SOCKET_CONNECTING, WEB_SOCKET_OPEN, type WebSocketLike } from '../transports';
import { OPENCLAW_GATEWAY_PROTOCOL_PROFILE } from './gateway-profiles';
import { HermesAdapter } from './hermes';
import { OpenClawAdapter } from './openclaw';

/*
 * The real adapter and client over a socket that plays an OpenClaw Gateway.
 * Requests and events have the shapes of OpenClaw 2026.10.2, unused fields included.
 */
const NOW = 1_800_000_000_000;
const LATER = NOW + 120_000;
const KEY = 'agent:main:clawket:trip';

const EXEC_METHODS = ['exec.approval.list', 'exec.approval.resolve'];
const ALL_METHODS = [
  ...EXEC_METHODS, 'plugin.approval.list', 'plugin.approval.resolve',
  'question.list', 'question.get', 'question.resolve',
];

const exec = (request: object = {}, row: object = {}) => ({
  id: 'exec-1',
  approvalKind: 'exec',
  request: {
    command: 'rm -rf build', commandPreview: null, commandArgv: ['rm', '-rf', 'build'], cwd: '/work', nodeId: null,
    host: 'gateway', security: 'allowlist', ask: 'on-miss', warningText: null, allowedDecisions: ['allow-once', 'deny'],
    agentId: 'main', sessionKey: KEY, runId: 'run-1', toolCallId: 'call-1', ...request,
  },
  createdAtMs: NOW - 1_000,
  expiresAtMs: LATER,
  ...row,
});
const plugin = (request: object = {}, row: object = {}) => ({
  id: 'plugin:1',
  approvalKind: 'plugin',
  request: {
    pluginId: 'mailer', title: 'Send an email', description: 'To two people', detail: 'Subject: Hello', severity: 'warning',
    toolName: 'send_mail', agentId: 'main', sessionKey: KEY, runId: 'run-1', ...request,
  },
  createdAtMs: NOW - 1_000,
  expiresAtMs: LATER,
  ...row,
});
const question = (row: object = {}, field: object = {}) => ({
  id: 'question-1',
  questions: [{
    questionId: 'when',
    header: 'Date',
    question: 'When do you leave?',
    options: [{ label: 'Friday', description: 'After work', value: 'fri' }, { label: 'Saturday' }],
    ...field,
  }],
  agentId: 'main',
  sessionKey: KEY,
  runId: 'run-1',
  createdAtMs: NOW - 1_000,
  expiresAtMs: LATER,
  status: 'pending',
  ...row,
});
const execUpdate = {
  type: 'approval_requested',
  sessionKey: KEY,
  approval: { kind: 'exec', id: 'exec-1', command: 'rm -rf build', decisions: ['allow-once', 'deny'], cwd: '/work', host: 'gateway', expiresAtMs: LATER },
};
const pluginApproval = {
  kind: 'plugin', id: 'plugin:1', pluginId: 'mailer', title: 'Send an email', description: 'To two people', detail: 'Subject: Hello', expiresAtMs: LATER,
};
const agentQuestion = {
  id: 'question-1',
  kind: 'form',
  title: 'When do you leave?',
  fields: [{
    id: 'when', header: 'Date', title: 'When do you leave?', allowCustom: false,
    options: [{ label: 'Friday', description: 'After work' }, { label: 'Saturday' }],
  }],
  expiresAtMs: LATER,
};

type Reply = { ok: true; payload: unknown } | { ok: false; error: object };
type Sent = { id: string; method: string; params: unknown };

class GatewaySocket implements WebSocketLike {
  public readyState = WEB_SOCKET_CONNECTING;
  public onopen: WebSocketLike['onopen'] = null;
  public onmessage: WebSocketLike['onmessage'] = null;
  public onerror: WebSocketLike['onerror'] = null;
  public onclose: WebSocketLike['onclose'] = null;

  constructor(private readonly answer: (request: Sent) => Reply) {}

  public open(): void {
    this.readyState = WEB_SOCKET_OPEN;
    this.onopen?.();
    this.receive(openClawFixture.frames.find(({ label }) => label === 'connect-start.challenge')!.payload);
  }

  public receive(frame: unknown): void {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }

  public send(data: unknown): void {
    if (typeof data !== 'string' || !data.startsWith('{')) return;
    const request = JSON.parse(data) as Sent;
    const reply = this.answer(request);
    queueMicrotask(() => this.receive({ type: 'res', id: request.id, ...reply }));
  }

  public close(code?: number, reason?: string): void {
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }
}

const record: ConnectionRecord = {
  id: 'openclaw-asks', backendKind: 'openclaw', transportKind: 'local', label: 'OpenClaw', createdAt: 1, url: 'ws://127.0.0.1:18789/ws',
};
const connected: OpenClawAdapter[] = [];

async function connect(methods: string[], replies: Record<string, unknown> = {}) {
  let supported = methods;
  let socket!: GatewaySocket;
  const requests: Array<{ method: string; params: unknown }> = [];
  const gateway = new GatewayClient({
    profile: OPENCLAW_GATEWAY_PROTOCOL_PROFILE,
    identityProvider: async () => ({ deviceId: 'device', publicKeyHex: '00'.repeat(32), secretKeyHex: '11'.repeat(64), createdAt: '2026-12-25T00:00:00.000Z' }),
    credentialStore: { getDeviceTokenRecord: async () => null, setDeviceTokenRecord: async () => undefined, deleteDeviceToken: async () => undefined },
    webSocketFactory: () => {
      socket = new GatewaySocket(({ method, params }) => {
        if (method === 'connect') return { ok: true, payload: { server: { version: '2026.10.2' }, features: { methods: supported } } };
        requests.push({ method, params });
        const reply = replies[method];
        if (reply instanceof Refusal) return { ok: false, error: reply.error };
        return { ok: true, payload: reply ?? {} };
      });
      setTimeout(() => socket.open(), 0);
      return socket;
    },
  });
  const adapter = new OpenClawAdapter(record, { gateway, historyCache: null });
  connected.push(adapter);
  await adapter.connect();
  const updates: SessionUpdate[] = [];
  adapter.on('update', (update) => { if (/approval|question/.test(update.type)) updates.push(update); });
  return {
    adapter,
    updates,
    replies,
    /** Requests about approvals, questions and runs; the handshake's own reads are left out. */
    asked: () => requests.filter(({ method }) => /approval|question|chat/.test(method)),
    event: (event: string, payload: unknown) => socket.receive({ type: 'event', event, payload }),
    drop: () => socket.close(1006, 'lost'),
    reconnectWith: async (next: string[]) => { supported = next; await adapter.connect(); },
  };
}

class Refusal {
  public readonly error: object;
  constructor(reason: string) {
    this.error = { code: 'INVALID_REQUEST', message: reason.toLowerCase().replace(/_/g, ' '), details: { reason } };
  }
}

beforeEach(() => { jest.spyOn(Date, 'now').mockReturnValue(NOW); });
afterEach(() => {
  for (const adapter of connected.splice(0)) adapter.disconnect();
  jest.restoreAllMocks();
});

describe('a Gateway that offers approvals and questions', () => {
  it('lists what waits on the whole connection and writes nothing to do it', async () => {
    const { adapter, asked } = await connect(ALL_METHODS, {
      'exec.approval.list': [exec()], 'plugin.approval.list': [plugin()], 'question.list': { questions: [question()] },
    });
    expect(adapter.capabilities.agentQuestions).toBe(true);
    expect(await adapter.management.approvals?.listPending?.()).toEqual([
      { sessionKey: KEY, approval: execUpdate.approval },
      { sessionKey: KEY, approval: pluginApproval },
    ]);
    expect(await adapter.questions?.listPending?.()).toEqual([{ sessionKey: KEY, question: agentQuestion }]);
    expect(await adapter.questions?.list(KEY)).toEqual([agentQuestion]);
    expect(await adapter.questions?.list('agent:main:main')).toEqual([]);
    expect(asked()).toEqual([
      { method: 'exec.approval.list', params: {} },
      { method: 'plugin.approval.list', params: {} },
      { method: 'question.list', params: {} },
      { method: 'question.list', params: {} },
      { method: 'question.list', params: {} },
    ]);
  });

  it('follows requests and what somebody else answered', async () => {
    const { updates, event, asked } = await connect(ALL_METHODS);
    event('exec.approval.requested', exec());
    event('plugin.approval.requested', plugin());
    event('question.requested', question());
    event('exec.approval.resolved', { id: 'exec-1', decision: 'allow-once', resolvedBy: 'desk', ts: NOW, request: exec().request });
    event('plugin.approval.resolved', { id: 'plugin:1', decision: 'deny', resolvedBy: 'desk', ts: NOW, request: plugin().request });
    event('question.resolved', { id: 'question-1', status: 'answered', answers: { when: ['fri'] } });
    event('question.resolved', { id: 'question-1', status: 'answered', answers: { when: ['fri'] } });
    event('question.resolved', { id: 'never-seen', status: 'expired' });
    expect(updates).toEqual([
      execUpdate,
      { type: 'approval_requested', sessionKey: KEY, approval: pluginApproval },
      { type: 'question_requested', sessionKey: KEY, question: agentQuestion },
      { type: 'approval_resolved', approvalId: 'exec-1', decision: 'allow-once', kind: 'exec' },
      { type: 'approval_resolved', approvalId: 'plugin:1', decision: 'deny', kind: 'plugin' },
      { type: 'question_resolved', sessionKey: KEY, questionId: 'question-1' },
    ]);
    expect(asked()).toEqual([]);
  });

  it('leaves expired, finished and unreadable entries out', async () => {
    const past = { expiresAtMs: NOW };
    const { adapter, updates, event } = await connect(ALL_METHODS, {
      'exec.approval.list': [exec({}, past), exec({ command: '' }), { id: 'exec-2' }, null, exec({}, { id: 'exec-3', expiresAtMs: null })],
      'plugin.approval.list': [plugin({}, past), plugin({ title: ' ' }), plugin({}, { id: 7 }), plugin({}, { expiresAtMs: undefined })],
      'question.list': { questions: [
        question(past), question({ status: 'answered' }), question({ questions: [] }), question({ id: '' }), question({}, { question: '' }),
        question({}, { options: [{ description: 'No label' }] }), 'question',
      ] },
    });
    expect((await adapter.management.approvals?.listPending?.())?.map(({ approval }) => approval.id)).toEqual(['exec-3']);
    expect(await adapter.questions?.listPending?.()).toEqual([]);
    event('plugin.approval.requested', { id: 'plugin:2' });
    event('question.requested', question(past));
    expect(updates).toEqual([]);
  });

  it('gives a request without a conversation to its Agent', async () => {
    const lost = { sessionKey: null };
    const { adapter, updates, event } = await connect(ALL_METHODS, {
      'exec.approval.list': [exec({ ...lost, agentId: 'work' })],
      'plugin.approval.list': [plugin({ ...lost, agentId: null })],
      'question.list': { questions: [question({ sessionKey: undefined, agentId: 'work' })] },
      'agents.list': { defaultId: 'home', mainKey: 'daily', agents: [{ id: 'home', name: 'Home' }, { id: 'work', name: 'Work' }] },
    });
    // Before the roster is known, the Gateway's own default names apply.
    event('plugin.approval.requested', plugin({ ...lost, agentId: null }));
    await adapter.listAgents();
    event('exec.approval.requested', exec({ ...lost, agentId: 'work' }));
    event('plugin.approval.requested', plugin({ ...lost, agentId: 'work' }));
    event('question.requested', question({ sessionKey: undefined, agentId: 'work' }));
    event('question.resolved', { id: 'question-1', status: 'cancelled' });
    expect(updates).toEqual([
      { type: 'approval_requested', sessionKey: 'agent:main:main', approval: pluginApproval },
      { type: 'approval_requested', agentId: 'work', approval: execUpdate.approval },
      { type: 'approval_requested', sessionKey: 'agent:work:daily', approval: pluginApproval },
      { type: 'question_requested', sessionKey: 'agent:work:daily', question: agentQuestion },
      { type: 'question_resolved', sessionKey: 'agent:work:daily', questionId: 'question-1' },
    ]);
    expect((await adapter.management.approvals?.listPending?.())?.map(({ sessionKey }) => sessionKey))
      .toEqual(['agent:work:daily', 'agent:home:daily']);
    expect((await adapter.questions?.listPending?.())?.map(({ sessionKey }) => sessionKey)).toEqual(['agent:work:daily']);
  });

  it('offers only what the Gateway accepts, refusing always, and passes its warning on', async () => {
    const { adapter } = await connect(ALL_METHODS, {
      'exec.approval.list': [exec({ allowedDecisions: undefined, warningText: 'Deletes files' })],
      'plugin.approval.list': [plugin({ allowedDecisions: ['allow-always', 'later'] })],
    });
    const approvals = (await adapter.management.approvals?.listPending?.())?.map(({ approval }) => approval);
    expect(approvals?.map(({ decisions }) => decisions)).toEqual([undefined, ['allow-always', 'deny']]);
    expect(approvals?.[0]).toMatchObject({ reason: 'Deletes files' });
  });

  it('sends the decision, the stored value of a choice, and custom text as typed', async () => {
    const { adapter, event, asked } = await connect(ALL_METHODS);
    event('question.requested', question({ questions: [
      question().questions[0],
      { questionId: 'who', header: 'People', question: 'Who comes?', multiSelect: true, isOther: true, options: [{ label: 'Ann', value: 'a' }, { label: 'Bo' }] },
      { questionId: 'note', header: '', question: 'Anything else?', options: [] },
    ] }));
    await adapter.management.approvals?.resolveExec('exec-1', 'allow-once');
    await adapter.management.approvals?.resolvePlugin?.('plugin:1', 'deny');
    await adapter.questions?.respond(KEY, 'question-1', { answers: { when: ['Friday'], who: ['Ann', 'Bo', 'Friday'], note: ['No'] } });
    expect(asked()).toEqual([
      { method: 'exec.approval.resolve', params: { id: 'exec-1', decision: 'allow-once' } },
      { method: 'plugin.approval.resolve', params: { id: 'plugin:1', decision: 'deny' } },
      { method: 'question.resolve', params: { id: 'question-1', answers: { answers: { when: ['fri'], who: ['a', 'Bo', 'Friday'], note: ['No'] } } } },
    ]);
  });

  it('describes several choices, custom answers and open questions', async () => {
    const { updates, event } = await connect(ALL_METHODS);
    event('question.requested', question({ questions: [
      { questionId: 'who', header: '', question: 'Who comes?', multiSelect: true, isOther: true, options: [{ label: 'Ann' }] },
      { questionId: 'note', header: 'Note', question: 'Anything else?', options: [] },
    ] }));
    expect(updates).toEqual([expect.objectContaining({ question: expect.objectContaining({ title: 'Who comes?', fields: [
      { id: 'who', title: 'Who comes?', options: [{ label: 'Ann' }], allowCustom: true, multiSelect: true },
      { id: 'note', header: 'Note', title: 'Anything else?', options: [], allowCustom: true },
    ] }) })]);
  });

  it.each([
    ['a secret', { isSecret: true }],
    ['a stored secret', { secretStore: { key: 'token' } }],
    ['a file', { resource: { kind: 'file' } }],
    ['an optional field', { allowEmpty: true }],
  ])('leaves a question that wants %s to the computer', async (_name, field) => {
    const { adapter, updates, event } = await connect(ALL_METHODS, { 'question.list': { questions: [question({}, field)] } });
    event('question.requested', question({}, field));
    event('question.resolved', { id: 'question-1', status: 'answered' });
    expect(await adapter.questions?.listPending?.()).toEqual([]);
    expect(updates).toEqual([]);
  });

  it('stops the task that asked when the question is cancelled', async () => {
    const { adapter, event, asked } = await connect(ALL_METHODS);
    event('question.requested', question());
    await adapter.questions?.respond(KEY, 'question-1', { cancelled: true });
    event('question.requested', question({ sessionKey: undefined }));
    await adapter.questions?.respond('agent:main:main', 'question-1', { cancelled: true });
    expect(asked()).toEqual([
      { method: 'question.resolve', params: { id: 'question-1', cancel: true } },
      { method: 'chat.abort', params: { sessionKey: KEY } },
      { method: 'question.resolve', params: { id: 'question-1', cancel: true } },
    ]);
  });

  it.each(['APPROVAL_NOT_FOUND', 'APPROVAL_ALREADY_RESOLVED'])('withdraws an approval the Gateway answers with %s', async (reason) => {
    const { adapter, updates } = await connect(ALL_METHODS, { 'exec.approval.resolve': new Refusal(reason), 'plugin.approval.resolve': new Refusal(reason) });
    await expect(adapter.management.approvals?.resolveExec('exec-1', 'deny')).rejects.toThrow();
    await expect(adapter.management.approvals?.resolvePlugin?.('plugin:1', 'deny')).rejects.toThrow();
    expect(updates).toEqual([
      { type: 'approval_resolved', approvalId: 'exec-1', decision: 'expired', kind: 'exec' },
      { type: 'approval_resolved', approvalId: 'plugin:1', decision: 'expired', kind: 'plugin' },
    ]);
  });

  it.each(['QUESTION_NOT_FOUND', 'QUESTION_ALREADY_TERMINAL'])('withdraws a question the Gateway answers with %s, and stops nothing', async (reason) => {
    const { adapter, updates, event, asked } = await connect(ALL_METHODS, { 'question.resolve': new Refusal(reason) });
    event('question.requested', question());
    updates.length = 0;
    await expect(adapter.questions?.respond(KEY, 'question-1', { cancelled: true })).rejects.toThrow();
    expect(updates).toEqual([{ type: 'question_resolved', sessionKey: KEY, questionId: 'question-1' }]);
    expect(asked().map(({ method }) => method)).toEqual(['question.resolve']);
  });

  it('keeps a request whose answer was refused for another reason', async () => {
    const { adapter, updates } = await connect(ALL_METHODS, {
      'plugin.approval.resolve': new Refusal('UNAVAILABLE'), 'question.resolve': new Refusal('QUESTION_INVALID_ANSWER'),
    });
    await expect(adapter.management.approvals?.resolvePlugin?.('plugin:1', 'deny')).rejects.toThrow();
    await expect(adapter.questions?.respond(KEY, 'question-1', { answers: { when: ['Someday'] } })).rejects.toThrow();
    expect(updates).toEqual([]);
  });

  it('forgets a question that was settled while the phone was away', async () => {
    const { adapter, updates, event } = await connect(ALL_METHODS, { 'question.list': { questions: [] } });
    event('question.requested', question());
    await adapter.questions?.listPending?.();
    event('question.resolved', { id: 'question-1', status: 'answered' });
    expect(updates.map(({ type }) => type)).toEqual(['question_requested']);
  });

  it('keeps an open answer through a dropped connection and follows the Gateway that comes back', async () => {
    const { adapter, drop, reconnectWith } = await connect(ALL_METHODS);
    drop();
    expect(adapter.state).not.toBe('ready');
    expect(adapter.questions).toBeDefined();
    await reconnectWith(EXEC_METHODS);
    expect(adapter.state).toBe('ready');
    expect(adapter.capabilities.agentQuestions).toBe(false);
    expect(adapter.questions).toBeUndefined();
  });

  it('asks during a heartbeat, which itself stays unseen', async () => {
    const { adapter, updates, event } = await connect(ALL_METHODS);
    const all: SessionUpdate[] = [];
    adapter.on('update', (update) => all.push(update));
    const run = { runId: 'run-1', sessionKey: KEY, isHeartbeat: true };
    event('agent', { ...run, stream: 'lifecycle', data: { phase: 'start', startedAt: NOW } });
    event('exec.approval.requested', exec());
    event('question.requested', question());
    event('agent', { ...run, stream: 'lifecycle', data: { phase: 'end' } });
    event('chat', { runId: 'run-1', sessionKey: KEY, state: 'final' });
    expect(updates.map(({ type }) => type)).toEqual(['approval_requested', 'question_requested']);
    expect(all.filter(({ type }) => type.startsWith('run_') || type.startsWith('agent_message') || type === 'error')).toEqual([]);
  });
});

describe('a Gateway that offers less', () => {
  const requests = (event: (name: string, payload: unknown) => void) => {
    event('exec.approval.requested', exec());
    event('plugin.approval.requested', plugin());
    event('question.requested', question());
    event('exec.approval.resolved', { id: 'exec-1', decision: 'deny' });
    event('plugin.approval.resolved', { id: 'plugin:1', decision: 'deny' });
    event('question.resolved', { id: 'question-1', status: 'answered' });
  };

  it('keeps an older Gateway exactly as it was', async () => {
    const { adapter, updates, event, asked } = await connect([]);
    expect(adapter.capabilities.agentQuestions).toBe(false);
    expect(adapter.questions).toBeUndefined();
    expect(Object.keys(adapter.management.approvals ?? {})).toEqual(['resolveExec']);
    requests(event);
    event('exec.approval.requested', exec({ sessionKey: null }));
    const { decisions: _decisions, ...asBefore } = execUpdate.approval;
    expect(updates).toEqual([
      { type: 'approval_requested', sessionKey: KEY, approval: asBefore },
      { type: 'approval_resolved', approvalId: 'exec-1', decision: 'deny', kind: 'exec' },
      { type: 'approval_requested', sessionKey: null, approval: asBefore },
    ]);
    await adapter.management.approvals?.resolveExec('exec-1', 'deny');
    expect(asked()).toEqual([{ method: 'exec.approval.resolve', params: { id: 'exec-1', decision: 'deny' } }]);
  });

  it('does not withdraw a command approval it could not read again', async () => {
    const { adapter, updates } = await connect([], { 'exec.approval.resolve': new Refusal('APPROVAL_NOT_FOUND') });
    await expect(adapter.management.approvals?.resolveExec('exec-1', 'deny')).rejects.toThrow();
    expect(updates).toEqual([]);
  });

  it('needs both reading and answering before it shows a kind', async () => {
    const { adapter, updates, event, asked } = await connect([...EXEC_METHODS, 'plugin.approval.list', 'question.list'], { 'exec.approval.list': [exec()] });
    expect(adapter.questions).toBeUndefined();
    expect(Object.keys(adapter.management.approvals ?? {}).sort()).toEqual(['listPending', 'resolveExec']);
    requests(event);
    expect(updates.map(({ type }) => type)).toEqual(['approval_requested', 'approval_resolved']);
    expect(await adapter.management.approvals?.listPending?.()).toHaveLength(1);
    expect(asked()).toEqual([{ method: 'exec.approval.list', params: {} }]);
  });

  it('reports a list the connection may not read, so nobody takes it for an empty one', async () => {
    const { adapter } = await connect(ALL_METHODS, { 'plugin.approval.list': new Refusal('MISSING_SCOPE'), 'question.list': new Refusal('MISSING_SCOPE') });
    await expect(adapter.management.approvals?.listPending?.()).rejects.toThrow();
    await expect(adapter.questions?.listPending?.()).rejects.toThrow();
  });
});

it('gives Hermes nothing from these events', () => {
  const gateway = new GatewayClient({ profile: OPENCLAW_GATEWAY_PROTOCOL_PROFILE });
  const adapter = new HermesAdapter({ ...record, id: 'hermes', backendKind: 'hermes' }, { gateway });
  const updates: SessionUpdate[] = [];
  adapter.on('update', (update) => updates.push(update));
  const { emit } = gateway as unknown as { emit(event: string, payload: unknown): void };
  emit.call(gateway, 'pluginApprovalRequested', { record: plugin() });
  emit.call(gateway, 'pluginApprovalResolved', { id: 'plugin:1', decision: 'deny' });
  emit.call(gateway, 'questionRequested', { record: question() });
  emit.call(gateway, 'questionResolved', { id: 'question-1' });
  expect(updates).toEqual([]);
  expect(adapter.capabilities.agentQuestions).toBeFalsy();
});
