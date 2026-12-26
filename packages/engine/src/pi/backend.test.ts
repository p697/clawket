import { EventEmitter } from 'node:events';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SessionOwnerLock, sessionOwner } from '@clawket/bridge-runtime/engine';
import { Refused } from '@clawket/inbox';
import type { BackendEvent } from '../backend';
import { temporaryHome } from '../../test/home';
import { Pi } from './backend';

const fake = vi.hoisted(() => ({
  native: '5d6be4ed-dc02-4c20-b7b1-089ec6206008', rpc: undefined as EventEmitter | undefined, calls: vi.fn(), reply: vi.fn(),
}));
vi.mock('@clawket/bridge-runtime/engine', async original => ({
  ...await original<object>(),
  PiRpc: class extends EventEmitter {
    constructor() { super(); fake.rpc = this; }
    request = fake.calls;
    send = fake.reply;
    async stop() { this.emit('exit'); }
  },
}));

let project: string;
let folder: string;
let backend: Pi;
let events: BackendEvent[];
let held: boolean;
const options = () => ({
  folder, project, command: process.execPath, env: { PI_CODING_AGENT_DIR: folder },
  terminals: async () => held ? [{ pid: 123, command: 'pi', folder: project }] : [],
});
beforeEach(async () => {
  folder = realpathSync.native(temporaryHome());
  project = realpathSync.native(temporaryHome());
  const sessions = join(folder, 'sessions');
  mkdirSync(sessions);
  writeFileSync(join(sessions, 'chat.jsonl'), [
    { type: 'session', id: fake.native, version: 3, cwd: project, timestamp: '2026-01-01T00:00:00Z' },
    { id: 'a', type: 'message', parentId: null, message: { role: 'user', content: 'A question', timestamp: 1 } },
    { id: 'b', type: 'message', parentId: 'a', message: { role: 'assistant', content: [{ type: 'text', text: 'An answer' }], timestamp: 2 } },
  ].map(r => JSON.stringify(r)).join('\n'));
  fake.calls.mockReset().mockImplementation(async (method: string) => method === 'get_state' ? { sessionId: fake.native, isStreaming: true } : {});
  fake.reply.mockClear();
  held = false;
  events = [];
  backend = new Pi(options());
  await backend.start(e => events.push(e));
});
afterEach(async () => { await backend.stop(); });

const message = { text: 'next', files: [], nonce: 'once' };

it('reads native history in the selected branch without running a process, and never sends over a terminal', async () => {
  const [row] = await backend.list();
  expect(row.session).toBe(fake.native);
  expect((await backend.page(row.session, {})).messages.map(m => m.text)).toEqual(['A question', 'An answer']);
  expect(backend.folders()).toEqual([project]);
  held = true;
  expect(await backend.stand(row.session)).toEqual({ holder: 'terminal' });
  await expect(backend.send(row.session, message)).rejects.toBeInstanceOf(Refused);
  expect(fake.calls).not.toHaveBeenCalled();
});

it('never steals a writer lock, even if the other process started between listing and sending', async () => {
  await backend.list();
  const lock = new SessionOwnerLock('pi', fake.native);
  try {
    await expect(backend.send(fake.native, message)).rejects.toBeInstanceOf(Refused);
    expect(fake.calls).not.toHaveBeenCalled();
  } finally { lock.close(); }
});

it('holds the lock through settling and answers only the question from that turn', async () => {
  await backend.list();
  fake.calls.mockImplementation(async (method: string) => {
    if (method === 'get_state') return { sessionId: fake.native, isStreaming: false };
    if (method === 'prompt') fake.rpc?.emit('event', { type: 'agent_start' });
    return {};
  });
  const { runId } = await backend.send(fake.native, message);
  expect(sessionOwner('pi', fake.native)?.pid).toBe(process.pid);
  fake.rpc?.emit('event', { type: 'extension_ui_request', id: 'q', title: 'Continue?', method: 'confirm' });
  const id = 'pi:' + runId + ':q';
  await expect(backend.answer('elsewhere', id, { answers: { q: ['yes'] } })).rejects.toBeInstanceOf(Refused);
  await backend.answer(fake.native, id, { answers: { q: ['no'] } });
  expect(fake.reply).toHaveBeenCalledWith({ type: 'extension_ui_response', id: 'q', confirmed: false });
  fake.rpc?.emit('event', { type: 'agent_settled' });
  await vi.waitFor(() => expect(sessionOwner('pi', fake.native)).toBeUndefined());
  expect(events.filter(e => e.type === 'run_finished')).toEqual([{ type: 'run_finished', sessionKey: fake.native, runId, stopReason: 'end_turn' }]);
});

it('keeps a new empty session through restarts without contacting Pi or accepting arbitrary folders', async () => {
  await backend.list();
  await expect(backend.create({ folder: temporaryHome(), nonce: 'other', choice: {} })).rejects.toBeInstanceOf(Refused);
  const created = await backend.create({ folder: project, nonce: 'new', choice: {} });
  await backend.stop();
  backend = new Pi(options());
  await backend.start(() => {});
  expect((await backend.list()).map(row => row.session)).toContain(created.session);
  expect(fake.calls).not.toHaveBeenCalled();
});
