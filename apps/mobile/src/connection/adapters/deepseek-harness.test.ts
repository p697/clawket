import { DeepSeekHarnessAdapter, dshSkillReport } from './deepseek-harness';
import { profileTraits } from './profile-traits';
import type { AgentAdapter, ConnectionRecord } from '@clawket/agent-protocol';
import type { WebSocketLike } from '../transports/types';

const HEALTH = {
  backend: 'deepseek-harness', bridgeVersion: '3.2.0', sessionActivity: 1, sessionCatalogSync: 1, profileVersion: 1,
  artifacts: true, promptStatus: true, projects: true, vision: false,
  capabilities: { steer: false, thinkingLevels: true, skills: true, sessionBranch: false },
};

class Socket implements WebSocketLike {
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror = null;
  onclose = null;
  sent: string[] = [];
  send(data: unknown) { this.sent.push(String(data)); }
  close() { this.readyState = 3; }
  open() { this.readyState = 1; this.onopen?.(); }
  last() { return JSON.parse(this.sent.at(-1)!); }
  respond(payload: unknown, ok = true, error?: { code?: string; message?: string }) {
    const request = this.last();
    this.onmessage?.({ data: JSON.stringify({ type: 'res', id: request.id, ok, payload, error }) });
  }
  event(event: string, payload: unknown) { this.onmessage?.({ data: JSON.stringify({ type: 'event', event, payload }) }); }
}

const record: ConnectionRecord = { id: 'phone', backendKind: 'deepseek-harness', transportKind: 'relay',
  label: 'DeepSeek Harness · Mac', url: 'wss://deepseek-harness-relay.clawket.ai/ws', createdAt: 1,
  relay: { gatewayId: 'gateway', clientToken: 'token', serverUrl: 'https://deepseek-harness-registry.clawket.ai' } };
let adapter: DeepSeekHarnessAdapter;
let sockets: Socket[];
const factory = () => { const socket = new Socket(); sockets.push(socket); return socket; };

async function ready(health: object = HEALTH) {
  const connected = adapter.connect(); sockets[0].open();
  sockets[0].respond(health); await connected;
}

beforeEach(() => {
  jest.useFakeTimers(); jest.spyOn(Math, 'random').mockReturnValue(0);
  sockets = [];
  adapter = new DeepSeekHarnessAdapter(record, { webSocketFactory: factory });
});
afterEach(() => { adapter.disconnect(); jest.clearAllTimers(); jest.useRealTimers(); jest.restoreAllMocks(); });

it('authenticates Relay with health and direct sockets with a token-bearing connect', async () => {
  await ready();
  expect(JSON.parse(sockets[0].sent[0]).method).toBe('health');
  adapter.disconnect();
  adapter = new DeepSeekHarnessAdapter({ ...record, transportKind: 'local', relay: undefined,
    url: 'ws://127.0.0.1:17890/v1/deepseek-harness/ws', auth: { token: 'private-token' } }, { webSocketFactory: factory });
  const connected = adapter.connect(); sockets.at(-1)!.open();
  expect(sockets.at(-1)!.last()).toMatchObject({ method: 'connect', params: { token: 'private-token' } });
  sockets.at(-1)!.respond(HEALTH); await connected;
  expect(adapter.connection).not.toHaveProperty('auth');
});

it('refuses a Bridge that reports another backend', async () => {
  const result = adapter.connect().catch(error => error);
  sockets[0].open(); sockets[0].respond({ ...HEALTH, backend: 'claude-code' });
  await jest.advanceTimersByTimeAsync(25_000);
  expect((await result).code).toBe('unsupported');
  expect(adapter.state).not.toBe('ready');
});

it('negotiates profile, projects, prompt status and thinking from health, never attachments or questions', async () => {
  expect(adapter.capabilities).toMatchObject({ profileManagement: false, projects: false, promptStatus: false, thinkingLevels: false, skills: false });
  await ready();
  expect(adapter.capabilities).toMatchObject({
    profileManagement: true, projects: true, promptStatus: true, thinkingLevels: true, skills: true, execApproval: true,
    attachments: false, sessionRename: false, sessionReset: false,
  });
  expect(adapter.capabilities.agentQuestions).toBeFalsy();
  expect(adapter.capabilities.sessionBranch).toBeFalsy();
  expect(adapter.capabilities.steer).toBeFalsy();
  expect((adapter as AgentAdapter).questions).toBeUndefined();
  expect(adapter.artifacts).toBeDefined();
  expect(adapter.readSessionActivity).toBeDefined();
  expect(adapter.getConnectionRuntimeMetadata().bridgeVersion).toBe('3.2.0');
  expect(profileTraits(adapter.management.profile)).toMatchObject({ skillToggles: false, quota: false });
  expect(profileTraits(adapter.management.profile).skillInvocation('lint')).toBe('/lint ');
});

it('keeps optional features off for an older Bridge without the negotiated fields', async () => {
  await ready({ backend: 'deepseek-harness', vision: true });
  expect(adapter.capabilities).toMatchObject({ profileManagement: false, projects: false, promptStatus: false, thinkingLevels: false, skills: false, attachments: false });
  await expect(adapter.management.profile!.usage()).rejects.toMatchObject({ code: 'unsupported' });
});

it('sends text only and refuses attachments before dispatch', async () => {
  await ready();
  const before = sockets[0].sent.length;
  let refused: unknown;
  try { void adapter.prompt('s', { text: 'look', idempotencyKey: 'k', attachments: [{ type: 'image', mimeType: 'image/png', content: 'AA==' }] } as never); }
  catch (error) { refused = error; }
  expect(refused).toMatchObject({ code: 'unsupported' });
  expect(sockets[0].sent).toHaveLength(before);
  const sent = adapter.prompt('s', { text: 'hello', idempotencyKey: 'k' });
  expect(sockets[0].sent).toHaveLength(before + 1);
  expect(sockets[0].last()).toMatchObject({ method: 'chat.send', params: { sessionKey: 's', text: 'hello', idempotencyKey: 'k' } });
  expect(sockets[0].last().params).not.toHaveProperty('attachments');
  sockets[0].respond({ runId: 'run-1' });
  await expect(sent).resolves.toEqual({ runId: 'run-1' });
});

it('remembers a chosen thinking level per conversation and sends it with the next message', async () => {
  await ready();
  const models = adapter.management.models!;
  const chosen = models.setThinkingLevel!('s', 'max');
  expect(sockets[0].last()).toMatchObject({ method: 'models.list', params: { sessionKey: 's' } });
  sockets[0].respond({ currentModel: 'deepseek-v4', currentProvider: '', currentBaseUrl: '', thinkingLevel: 'high', thinkingLevels: ['off', 'low', 'high', 'max'], models: [] });
  expect(await chosen).toMatchObject({ thinkingLevel: 'max', thinkingLevels: ['off', 'low', 'high', 'max'] });

  const read = models.getSelection!('s');
  sockets[0].respond({ currentModel: 'deepseek-v4', currentProvider: '', currentBaseUrl: '', thinkingLevel: 'high', thinkingLevels: ['off', 'low', 'high', 'max'], models: [] });
  expect((await read).thinkingLevel).toBe('max');

  void adapter.prompt('s', { text: 'think hard', idempotencyKey: 'k1' }).catch(() => undefined);
  expect(sockets[0].last().params).toMatchObject({ sessionKey: 's', thinkingLevel: 'max' });
  void adapter.prompt('other', { text: 'plain', idempotencyKey: 'k2' }).catch(() => undefined);
  expect(sockets[0].last().params).not.toHaveProperty('thinkingLevel');

  const refused = models.setThinkingLevel!('s', 'xhigh').catch(error => error);
  sockets[0].respond({ currentModel: 'deepseek-v4', currentProvider: '', currentBaseUrl: '', thinkingLevels: ['off', 'low', 'high', 'max'], models: [] });
  expect((await refused).code).toBe('unsupported');
});

it('maps approvals to the shared envelope and never sends persistent consent', async () => {
  await ready();
  const approvals = adapter.management.approvals!;
  const listed = approvals.listExec!('s');
  const approval = { kind: 'exec', id: 'perm-1', command: 'rm -rf build', decisions: ['allow-once', 'deny'] };
  sockets[0].respond([approval]);
  expect(await listed).toEqual([{ sessionKey: 's', approval }]);
  const allowed = approvals.resolveExec('perm-1', 'allow-always');
  expect(sockets[0].last()).toMatchObject({ method: 'approvals.resolve', params: { id: 'perm-1', decision: 'allow-once' } });
  sockets[0].respond({ ok: true }); await allowed;
  const denied = approvals.resolveExec('perm-1', 'deny');
  expect(sockets[0].last().params.decision).toBe('deny');
  sockets[0].respond({ ok: true }); await denied;
});

it('listens to its own update event, scopes session updates and pages desktop follow-ups by cursor', async () => {
  await ready();
  const listener = jest.fn(); adapter.on('update', listener);
  sockets[0].event('claude-code.update', { type: 'agent_message_chunk', sessionKey: 's', text: 'ignored' });
  expect(listener).not.toHaveBeenCalled();
  sockets[0].event('deepseek-harness.update', { type: 'agent_message_chunk', sessionKey: 's', runId: 'r', text: 'Hi' });
  expect(listener).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'agent_message_chunk', textMode: 'snapshot' }));
  sockets[0].event('deepseek-harness.update', { type: 'history_reconciled', sessionKey: 's', history: { key: 's', messages: [], hasActiveRun: true } });
  expect(listener).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'history_reconciled', history: expect.objectContaining({ pagination: 'cursor' }) }));
  sockets[0].event('deepseek-harness.update', { type: 'session_info_update', session: { key: 's', connectionId: '', canContinue: false, continuationBlockedReason: 'in_use' } });
  expect(listener).toHaveBeenLastCalledWith({ type: 'session_info_update', session: expect.objectContaining({ connectionId: 'phone', continuationBlockedReason: 'in_use' }) });
});

it('creates conversations in a chosen project without a fork source', async () => {
  await ready();
  const updates = jest.fn(); adapter.on('update', updates);
  const created = adapter.createSession('deepseek-harness', { projectId: 'p', fromSession: 'old', title: 'Plan' });
  expect(sockets[0].last()).toMatchObject({ method: 'sessions.create', params: { projectId: 'p', title: 'Plan' } });
  expect(sockets[0].last().params).not.toHaveProperty('fromSession');
  sockets[0].respond({ key: 'new', title: 'Plan' });
  await expect(created).resolves.toEqual({ key: 'new', title: 'Plan', connectionId: 'phone' });
  expect(updates).toHaveBeenCalledWith({ type: 'session_info_update', session: { key: 'new', title: 'Plan', connectionId: 'phone' } });
  expect((adapter as AgentAdapter).patchSession).toBeUndefined();
  expect((adapter as AgentAdapter).resetSession).toBeUndefined();
});

it('validates profile replies, accepting the Bridge-labelled instruction files', async () => {
  await ready();
  const profile = adapter.management.profile!;
  const files = [
    { id: 'a', name: 'AGENTS.md', scope: 'project', exists: true },
    { id: 'b', name: 'CLAUDE.md', scope: 'project', exists: true },
    { id: 'c', name: 'DeepSeek Harness · AGENTS.md', scope: 'user', exists: false },
  ];
  const listed = profile.instructions('p');
  sockets[0].respond(files);
  await expect(listed).resolves.toEqual(files);
  const corrupted = profile.instructions('p');
  sockets[0].respond([{ id: 'x', name: '../secrets.md', scope: 'project', exists: true }]);
  await expect(corrupted).rejects.toMatchObject({ code: 'unsupported' });
  const before = sockets[0].sent.length;
  await expect(profile.setSkillEnabled('skill', false)).rejects.toMatchObject({ code: 'unsupported' });
  expect(sockets[0].sent).toHaveLength(before);
});

it('reports a missing Bridge as offline with the DeepSeek Harness wording', async () => {
  const result = adapter.connect().catch(error => error);
  sockets[0].open(); sockets[0].respond(undefined, false, { code: 'BRIDGE_UNAVAILABLE', message: 'x' });
  await jest.advanceTimersByTimeAsync(25_000);
  const error = await result;
  expect(error.code).toBe('bridge_offline');
  expect(error.message).toContain('DeepSeek Harness');
});

describe('dshSkillReport', () => {
  it('invokes a skill with its slash name and keeps unusable rows out of the composer', () => {
    const report = dshSkillReport([
      { id: '1', name: 'release-notes', description: 'Draft notes', scope: 'project', enabled: true, editable: false },
      { id: '2', name: 'off-skill', description: '', scope: 'user', enabled: false, editable: false },
      { id: '3', name: '../escape', description: '', scope: 'user', enabled: true, editable: false },
      'corrupted',
    ]);
    expect(report.skills.map(skill => [skill.name, skill.invocation])).toEqual([
      ['release-notes', '/release-notes '],
      ['off-skill', undefined],
    ]);
    expect(report.skills[1]).toMatchObject({ disabled: true, eligible: false });
  });

  it('accepts an already shaped report and treats malformed input as empty', () => {
    expect(dshSkillReport({ skills: [{ name: 'lint' }] }).skills.map(skill => skill.name)).toEqual(['lint']);
    expect(dshSkillReport(null).skills).toEqual([]);
    expect(dshSkillReport({ skills: 'nope' }).skills).toEqual([]);
  });
});
