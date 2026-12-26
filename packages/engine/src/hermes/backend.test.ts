import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { temporaryHome } from '../../test/home';
import type { BackendEvent } from '../backend';
import { Hermes } from './backend';
import { localBase } from './api';

const features = { run_submission: true, run_events_sse: true, run_stop: true, session_resources: true, run_approval_response: true };
const result = (body: object, status = 200) => new Response(JSON.stringify(body), { status });
const stream = (events: object[]) => new Response(events.map(event => 'data: ' + JSON.stringify(event) + '\r\n\r\n').join(''));
const out = { text: 'Hello', nonce: 'once', files: [] };
const folder = () => temporaryHome();
let root: string;
let backend: Hermes;
let events: BackendEvent[];
let routes: [string, string][];
let handle: (path: string, init: RequestInit) => Response;
const gateway = vi.fn();
const make = () => new Hermes({
  folder: root, user: root, gateway,
  env: { PATH: '', HERMES_HOME: join(root, 'hermes'), CLAWKET_HERMES_API_URL: 'http://127.0.0.1:8642' },
  fetch: async (url, init) => {
    const path = new URL(String(url)).pathname;
    routes.push([path, init?.method ?? 'GET']);
    if (path === '/health') return result({ platform: 'hermes-agent', version: '1.0' });
    if (path === '/api/sessions') return result({ data: [
      { id: 'recent', _lineage_root_id: 'original', title: 'Conversation', last_active: 100 },
      { id: 'original', last_active: 1 }, { id: 'worker', source: 'subagent' },
    ] });
    if (path === '/v1/runs') return result({ run_id: 'run' });
    return handle(path, init ?? {});
  },
});
beforeEach(() => {
  root = folder();
  events = [];
  routes = [];
  gateway.mockReset();
  handle = path => path === '/v1/capabilities' ? result({ features }) : result({});
  backend = make();
});
const start = async () => backend.start(e => events.push(e));
afterEach(async () => { await backend.stop(); });

it('does not send an account login to a remote endpoint, embedded login or a different URL scheme', () => {
  for (const url of ['https://example.com', 'http://user@localhost', 'ftp://localhost']) expect(() => localBase(url)).toThrow();
});

it.each([
  [401, 'denied'], [403, 'denied'], [404, 'outdated'], [200, 'outdated'],
])('does not replace an existing gateway on HTTP %i or a missing API capability', async (status, state) => {
  handle = () => result({ features: {} }, Number(status));
  await start();
  expect(backend.seat.state).toBe(state);
  expect(gateway).not.toHaveBeenCalled();
});

it('keeps lineage across a native compression and maps tools onto their results', async () => {
  await start();
  expect(await backend.list()).toMatchObject([{ session: 'original', at: 100000 }]);
  handle = () => result({ data: [
    { id: 1, role: 'user', content: 'hello' },
    { id: 2, role: 'assistant', content: '', tool_calls: [{ id: 'c', function: { name: 'file', arguments: '{"path":"hello"}' } }] },
    { id: 3, role: 'tool', tool_call_id: 'c', content: '{"success":true}' },
    { id: 4, role: 'assistant', content: 'done' },
  ] });
  expect((await backend.page('original', {})).messages).toMatchObject([
    { role: 'user', text: 'hello' }, { role: 'tool', tool: { status: 'success', callId: 'c', input: { path: 'hello' } } },
    { role: 'assistant', text: 'done' },
  ]);
  expect(routes.at(-1)).toEqual(['/api/sessions/recent/messages', 'GET']);
});

it('falls back to the same run after a broken stream, preserving streamed whitespace and the unapplied steer', async () => {
  await start();
  await backend.list();
  handle = path => path.endsWith('/events') ? stream([{ event: 'message.delta', delta: 'a' }, { event: 'message.delta', delta: ' b' }])
    : result({ status: 'completed', pending_steer: 'please wait' });
  await backend.send('original', out);
  await vi.waitFor(() => expect(events.at(-1)).toMatchObject({
    type: 'run_finished', stopReason: 'end_turn', unappliedInput: 'please wait', message: { content: 'a b' },
  }));
  expect(routes.filter(([_, method]) => method === 'POST')).toEqual([['/v1/runs', 'POST']]);
});

it('watches an approval across restart without replaying the prompt, and refuses an answer from the wrong conversation', async () => {
  await start();
  await backend.list();
  const ask = { request_id: 'ask', command: 'do work' };
  handle = path => path.endsWith('/events') ? stream([{ event: 'approval.request', ...ask }])
    : result({ status: 'waiting_for_approval', approval: ask });
  await backend.send('original', out);
  await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ type: 'asked', ask: { id: 'hermes:run:ask' } }));
  await backend.stop();
  backend = make();
  events = [];
  const previous = handle;
  handle = (path, init) => path === '/v1/capabilities' ? result({ features }) : previous(path, init);
  await start();
  await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ type: 'asked', ask: { detail: 'do work' } }));
  await expect(backend.answer('wrong', 'hermes:run:ask', { pick: 'once' })).rejects.toThrow();
  await backend.answer('original', 'hermes:run:ask', { pick: 'deny' });
  expect(routes.filter(([_, method]) => method === 'POST')).toEqual([['/v1/runs', 'POST'], ['/v1/runs/run/approval', 'POST']]);
});
