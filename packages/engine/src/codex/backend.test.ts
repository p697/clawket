import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Refused } from '@clawket/inbox';
import { PHONE, startHub } from '../../test/fake-hub';
import { temporaryHome } from '../../test/home';
import type { BackendEvent } from '../backend';
import { Codex } from './backend';

const fake = vi.hoisted(() => ({
  guards: vi.fn((): string[] => []), request: vi.fn(), sessionOwner: vi.fn(), answer: vi.fn(), active: vi.fn(), sessions: vi.fn(), catalog: vi.fn(),
  emit: (_type: string, _event: unknown): boolean => false,
}));
vi.mock('@clawket/bridge-runtime/engine', async original => ({
  ...await original<object>(),
  sessionOwner: fake.sessionOwner,
  resolveCodexExecutable: () => ({ command: process.execPath, prefix: [] }),
  CodexService: class extends EventEmitter {
    constructor() { super(); fake.emit = this.emit.bind(this); }
    engineSessions = fake.sessions;
    unconfirmedSessions = fake.guards;
    request = fake.request;
    activeRun = fake.active;
    answerElicitation = fake.answer;
    nativeRef = (key: string) => ({ nativeId: key, cwd: 'project' });
    historyStamp = () => 'same';
    readConfig = async () => ({ provider: 'openai', model: 'new' });
    modelCatalog = fake.catalog;
    stop = async () => {};
  },
}));

const native = {
  key: 'native', title: 'Existing chat', source: 'native', canContinue: true, lastActivityAt: 10,
  allowedActions: { rename: false }, project: { path: 'project', available: true },
};
const events: BackendEvent[] = [];
const out = { nonce: 'message', text: 'hello', files: [] };
const calls = () => fake.request.mock.calls.map(([{ method }]) => method);
let backend: Codex;
beforeEach(async () => {
  vi.resetAllMocks();
  events.length = 0;
  fake.sessions.mockResolvedValue([native]);
  fake.request.mockResolvedValue([]);
  const folder = temporaryHome();
  backend = new Codex({ folder, project: folder });
  await backend.start(e => events.push(e));
});
afterEach(async () => { await backend.stop(); });

it('retains the previous full catalog if the archive half could not load', async () => {
  fake.request.mockResolvedValueOnce([{ ...native, key: 'old' }]);
  expect(await backend.list()).toMatchObject([
    { session: 'native', title: 'Existing chat', at: 10 }, { session: 'old', archived: true },
  ]);
  fake.sessions.mockResolvedValueOnce([]);
  fake.request.mockRejectedValueOnce(new Error('offline'));
  await expect(backend.list()).rejects.toThrow('offline');
  expect(await backend.stand('native')).toEqual({ branches: true });
});

it('keeps held conversations on the official queue, with a refusal only when known rejected', async () => {
  fake.sessions.mockResolvedValue([{ ...native, canContinue: false, continuationBlockedReason: 'in_use', canQueue: true }]);
  const [row] = await backend.list();
  expect(row.holding).toEqual({ holder: 'program', queue: true, branches: true });
  fake.request.mockResolvedValueOnce({ status: 'unknown' });
  await expect(backend.enqueue('native', out)).rejects.not.toBeInstanceOf(Refused);
  fake.request.mockResolvedValueOnce({ status: 'rejected' });
  await expect(backend.enqueue('native', out)).rejects.toBeInstanceOf(Refused);
  fake.request.mockResolvedValueOnce({ status: 'queued' });
  expect(await backend.evidence(out.nonce, 'native')).toEqual({ session: 'native', to: 'official' });
  expect(calls()).toEqual(['sessions.archived', 'chat.queue', 'chat.queue', 'chat.queueReceipt']);
  expect(fake.request.mock.calls[1][0].params).toEqual({ sessionKey: 'native', message: out.text, idempotencyKey: out.nonce });
});

it('does not guide another window or a changed run and waits for its own native turn id', async () => {
  fake.active.mockReturnValueOnce({ runId: 'run', external: true, turnId: 'native' });
  await expect(backend.steer('s', 'run', out)).rejects.toBeInstanceOf(Refused);
  fake.active.mockReturnValueOnce({ runId: 'next', turnId: 'new' });
  await expect(backend.steer('s', 'run', out)).rejects.toBeInstanceOf(Refused);
  fake.active.mockReturnValueOnce({ runId: 'run' }).mockReturnValueOnce({ runId: 'run', turnId: 't' });
  await backend.steer('s', 'run', out);
  expect(calls()).toEqual(['chat.steer']);
});

it('does not hide risk, arguments or the server behind an approval, and permits a single answer', async () => {
  fake.emit('elicitation', {
    id: 'call', key: 's', serverName: 'helper', app: 'Notes', message: 'Type', detail: '{"what":"a"}', highRisk: true, subtitle: 'Read first',
  });
  expect(events.at(-1)).toMatchObject({
    type: 'asked', sessionKey: 's', ask: { where: 'helper', picks: ['once', 'deny'], detail: 'Type\n\nRead first\n\n⚠\n\n{"what":"a"}' },
  });
  await expect(backend.answer('other', 'codex:call', { pick: 'once' })).rejects.toBeInstanceOf(Refused);
  await backend.answer('s', 'codex:call', { pick: 'deny' });
  await expect(backend.answer('s', 'codex:call', { pick: 'once' })).rejects.toBeInstanceOf(Refused);
  expect(fake.answer.mock.calls).toEqual([['call', false]]);
  expect(events.at(-1)).toEqual({ type: 'settled', askId: 'codex:call' });
});

it('recovers a partial native history, passing quiet only for read-ahead', async () => {
  fake.request.mockResolvedValueOnce({ messages: [], incomplete: true }).mockResolvedValueOnce({ messages: [] });
  expect(await backend.page('s', { quiet: true })).toMatchObject({ incomplete: true });
  await backend.page('s', {});
  expect(backend.stamp('s')).toEqual({ mark: 'same' });
  expect(fake.request.mock.calls.map(([call]) => call.params)).toEqual([{ sessionKey: 's', quiet: true }, { sessionKey: 's' }]);
});

it('uses the offered provider, speeds and levels and takes back an empty chat when its choice is refused', async () => {
  fake.catalog.mockResolvedValue([{ id: 'new', name: 'New', efforts: ['high'], speeds: [{ id: 'fast' }] }]);
  expect(await backend.models({}, false)).toEqual({ models: [], now: { speed: 'standard' } });
  expect(fake.catalog).not.toHaveBeenCalled();
  expect(await backend.models({}, true)).toMatchObject({ now: { model: 'new' }, models: [{ levels: [{ id: 'high' }], speeds: [{ id: 'fast' }] }] });
  fake.request.mockResolvedValueOnce({ ...native, key: 'new-session' })
    .mockResolvedValueOnce({ currentModel: 'new', currentProvider: 'openai' });
  await expect(backend.create({ choice: { level: 'unavailable' }, nonce: 'create' })).rejects.toBeInstanceOf(Refused);
  expect(calls()).toEqual(['sessions.create', 'models.list', 'sessions.delete']);
  expect(fake.request.mock.calls[2][0].params).toEqual({ sessionKey: 'new-session' });
});

it('distinguishes an unacknowledged dispatch from a known pre-dispatch refusal', async () => {
  fake.request.mockRejectedValueOnce(new Error('Connection lost')).mockRejectedValueOnce(new Error('This session is busy. Stop it or send guidance.'));
  await expect(backend.send('s', out)).rejects.not.toBeInstanceOf(Refused);
  await expect(backend.send('s', out)).rejects.toBeInstanceOf(Refused);
  expect(calls()).toEqual(['chat.send', 'chat.send']);
});

it('inserts the native invocation once, keeps ordinary prompts intact and refuses missing skills', async () => {
  fake.request.mockImplementation(async ({ method }) => method === 'skills.list'
    ? { skills: [{ name: 'Review', skillKey: 'review', invocation: '$review ' }] }
    : { runId: 'r' });
  await backend.send('s', { ...out, skill: 'review' });
  await backend.send('s', { ...out, skill: 'review', text: '$review hello' });
  await expect(backend.send('s', { ...out, skill: 'missing' })).rejects.toBeInstanceOf(Refused);
  const sent = fake.request.mock.calls.filter(([frame]) => frame.method === 'chat.send');
  expect(sent.map(([frame]) => frame.params.text)).toEqual(['$review hello', '$review hello']);
});


const preset = (mode: string, requiresConfirmation = false, availableModes?: string[]) => ({
  permissions: { scope: 'session', available: true, mode, requiresConfirmation, ...(availableModes && { availableModes }) },
});
const all = ['workspace', 'full-access', 'read-only', 'future'];

it('restores an outstanding permissions guard and unlocks the conversation only after a verified explicit choice', async () => {
  fake.guards.mockReturnValue(['native']);
  const { ask, page } = await startHub([backend]);
  const key = 'codex:native';
  const window = page();
  window.gate.view(key);
  fake.request.mockImplementation(async ({ method }) => method === 'chat.history' ? { messages: [] }
    : method === 'models.list' ? preset('workspace', true, all) : []);
  expect((await ask('conv', { key })).route).toMatchObject({ how: 'no', why: { say: 'route.confirmSettings' } });
  const offered = await ask('permissions', { key });
  expect(offered.requiresConfirmation).toBe(true);
  expect(offered.now).toBeUndefined();
  expect(offered.modes.map(choice => choice.id)).toEqual(['read-only', 'workspace', 'full-access']);
  expect(offered.modes.at(-1)).toMatchObject({ full: true, name: { say: 'ask.fullAccess' } });
  fake.request.mockResolvedValueOnce(preset('workspace', true, all))
    .mockResolvedValueOnce(preset('full-access', false, all)).mockResolvedValueOnce(preset('full-access', false, all));
  const actual = await ask('permissions', { key, mode: 'full-access' });
  expect(actual.now).toBe('full-access');
  expect(actual.requiresConfirmation).toBeUndefined();
  expect(calls().slice(-3)).toEqual(['models.list', 'models.permissions', 'models.list']);
  expect(window.of('asks').at(-1)?.route).toMatchObject({ how: 'send' });
  expect((await ask('conv', { key })).route.how).toBe('send');
});

it('does not invent a preset, apply a removed one, or infer access from an uncertain result', async () => {
  await backend.list();
  await expect(backend.permissions('native', 'future')).rejects.toBeInstanceOf(Refused);
  fake.request.mockResolvedValueOnce(preset('future'));
  expect(await backend.permissions('native')).toEqual({ modes: [] });
  fake.request.mockResolvedValueOnce(preset('workspace', false, ['workspace']));
  await expect(backend.permissions('native', 'full-access')).rejects.toBeInstanceOf(Refused);
  expect(calls()).not.toContain('models.permissions');
  for (const checked of [preset('workspace', false, all), preset('read-only', true, all), {}, preset('read-only')]) {
    fake.request.mockResolvedValueOnce(preset('workspace', false, all))
      .mockResolvedValueOnce(preset('read-only', false, all)).mockResolvedValueOnce(checked);
    await expect(backend.permissions('native', 'read-only')).rejects.toMatchObject({ why: { say: 'error.uncertain' } });
    expect(await backend.stand('native')).toMatchObject({ unconfirmed: {} });
  }
  fake.request.mockResolvedValueOnce(preset('workspace', false, all)).mockRejectedValueOnce(new Error('timeout'));
  await expect(backend.permissions('native', 'read-only')).rejects.toThrow('timeout');
  expect(await backend.stand('native')).toMatchObject({ unconfirmed: {} });
});

it('rechecks scope and write access before dispatch, including revocation while presets load', async () => {
  const { devices, page } = await startHub([backend]);
  const readOnly = page({ ...PHONE, id: 'view', write: false });
  expect(readOnly.of('hello')[0]?.host.agents[0]?.modes).toBeUndefined();
  expect(readOnly.of('hello')[0]?.host.can.permissions).toBeUndefined();
  const window = page(PHONE);
  const params = { key: 'codex:native', mode: 'workspace' };
  for (const changed of [{ ...PHONE, write: false }, { ...PHONE, scope: [] }, undefined]) {
    devices.set(PHONE.id, PHONE);
    fake.request.mockImplementationOnce(async () => {
      if (changed) devices.set(PHONE.id, changed);
      else devices.delete(PHONE.id);
      return preset('read-only', false, all);
    });
    expect(await window.gate.request('permissions', params)).toMatchObject({ ok: false });
    expect(await window.gate.request('permissions', { key: params.key })).toMatchObject({ ok: false });
  }
  expect(calls()).toEqual(['sessions.archived', 'models.list', 'models.list', 'models.list']);
});


it('does not dispatch after a slow preset read has timed out or while another program holds the conversation', async () => {
  fake.sessions.mockResolvedValue([native, { ...native, key: 'held', canContinue: false, continuationBlockedReason: 'in_use' }]);
  const { refusal } = await startHub([backend]);
  const mode = 'read-only';
  expect(await refusal('permissions', { key: 'codex:held', mode })).toBe('error.modelLocked');
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  try {
    fake.request.mockImplementationOnce(() => new Promise(resolve => setTimeout(() => resolve(preset('workspace', false, all)), 32_000)));
    const result = refusal('permissions', { key: 'codex:native', mode });
    await vi.advanceTimersByTimeAsync(35_000);
    expect(await result).toBe('error.uncertain');
    expect(calls()).not.toContain('models.permissions');
  } finally {
    vi.useRealTimers();
  }
});
