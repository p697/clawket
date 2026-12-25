import { afterEach, describe, expect, it, vi } from 'vitest';
import { Access, Denied } from '../src/access';
import { Chat } from '../src/chat';
import { serve } from '../src/server';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Reading } from '../src/reading';
import { catalog, history, thread } from '../src/conversations';
import { identity, names, unsentCommand, type Backend, type Device, type Host } from '../src/model';
import { buildTurns } from '../src/work';

const device: Device = { id: 'codex', backend: 'codex', label: 'Codex', installed: true, connected: true };
const scope = { id: 'codex', key: '1' };
function setup(backend: Backend = 'codex') {
  let held = false;
  const rpc = vi.fn(async (_id: string, m: string, p: Record<string, unknown>): Promise<unknown> => {
    switch (m) {
      case 'health':
        return { sessionQueue: 1 };
      case 'projects.list':
        return [];
      case 'sessions.list':
        return ['1', '2'].map((key) => ({
          key,
          source: held ? 'native' : 'bridge',
          canContinue: !held,
          canQueue: held,
          continuationBlockedReason: held ? 'in_use' : undefined,
        }));
      case 'chat.history':
        return { key: p.sessionKey, messages: [{ role: 'user', text: 'hi' }] };
      case 'approvals.list':
        return [{ sessionKey: '1', approval: { kind: 'exec', id: 'a', command: 'cmd' } }];
      case 'questions.list':
        return [{ id: 'q', kind: 'input' }];
      case 'chat.send':
        return { runId: 'run' };
      case 'chat.queue':
        return { status: 'queued' };
      default:
        return {};
    }
  });
  const host: Host = {
    inventory: async () => [{ ...device, backend }],
    start: async () => device,
    invite: async () => ({ qr: 'payload' }),
    call: rpc,
    close: async () => {},
  };
  const chat = new Chat(host, { pickDirectory: async () => undefined, openBrowser: () => {} });
  const request = (op: string, extra = {}, token = chat.access.owner) =>
    chat.handle(token, { op, ...scope, ...extra }, 'local');
  const guest = (write = false) => {
    const g = chat.access.request();
    chat.access.allow(g.id, identity(scope), write);
    return g;
  };
  return {
    chat,
    host,
    rpc,
    request,
    guest,
    hold: () => {
      held = true;
      chat.invalidate();
    },
  };
}
afterEach(() => vi.restoreAllMocks());
describe('temporary browser', () => {
  it('does not treat the displayed six digits as access', () => {
    const a = new Access();
    const g = a.request(100);
    expect(() => a.get(g.code, 110)).toThrow(Denied);
    expect(() => a.allow(g.id, 'x', false, 90100)).toThrow(Denied);
    expect(() => a.get(g.token, 90100)).toThrow(Denied);
  });
  it('cannot escalate or read another session, even on the same backend', async () => {
    const { guest, request, chat } = setup();
    const g = guest();
    expect(await request('workspace', {}, g.token)).toMatchObject({
      local: false,
      write: false,
      agents: [{ sessions: [{ key: '1' }] }],
    });
    expect(await request('history', {}, g.token)).toMatchObject({ approvals: [], questions: [] });
    await expect(request('history', { key: '2' }, g.token)).rejects.toThrow(Denied);
    for (const op of [
      'invite',
      'start',
      'send',
      'create',
      'approve',
      'answer',
      'abort',
      'grant',
      'artifact',
      'revoke',
      'chat.send',
      'read',
    ]) {
      await expect(request(op, {}, g.token)).rejects.toThrow();
    }
    expect(() => chat.access.allow(g.id, '2', true)).toThrow(Denied);
    await request('revoke', { grant: g.id });
    await expect(request('history', {}, g.token)).rejects.toThrow(Denied);
  });
  it('discards history that was pending when a new run began', async () => {
    const { request, chat, rpc } = setup();
    await request('workspace');
    rpc.mockImplementationOnce(async () => {
      chat.live.observe('codex', { payload: { type: 'run_started', sessionKey: '1', runId: 'new' } });
      return { messages: [{ id: 'outdated', text: 'old', role: 'assistant' }] };
    });
    await expect(request('history')).rejects.toMatchObject({ code: 'catalog_changed' });
    await expect(request('history')).resolves.toMatchObject({ messages: [{ text: 'hi' }] });
  });
  it('does not display an invitation after its authenticated owner was replaced', async () => {
    const { request, chat, host } = setup();
    await request('workspace');
    // Replace the owner after permission checks and before the QR
    // reaches the caller. A single microtask could race the route lookup.
    const invitation = vi.spyOn(host, 'invite').mockImplementationOnce(async () => {
      chat.disconnected('codex');
      return { qr: 'payload' };
    });
    await expect(request('invite')).rejects.toThrow(Denied);
    expect(invitation).toHaveBeenCalledOnce();
  });
  it('requires a new epoch for every local connection after losing the host child', async () => {
    const { request, chat, guest, rpc } = setup();
    const g = guest(true);
    await request('workspace');
    chat.disconnected();
    await expect(request('workspace')).resolves.toMatchObject({ connections: 1, agents: [{ epoch: 1 }] });
    const stale = { nonce: crypto.randomUUID(), text: 'old' };
    await expect(request('send', stale)).rejects.toThrow(Denied);
    await expect(request('send', stale, g.token)).rejects.toThrow(Denied);
    await expect(request('send', { ...stale, epoch: 1 })).resolves.toMatchObject({ status: 'accepted' });
    expect(rpc.mock.calls.filter(([, method]) => method === 'chat.send')).toHaveLength(1);
    chat.disconnected('codex');
    chat.disconnected();
    await expect(request('workspace')).resolves.toMatchObject({ connections: 3, agents: [{ epoch: 3 }] });
    await expect(request('history', { epoch: 2 })).rejects.toThrow(Denied);
  });
  it('revalidates a grant across asynchronous reads', async () => {
    const { guest, request, chat, rpc } = setup();
    const g = guest(true);
    await request('workspace');
    rpc.mockImplementationOnce(async () => {
      chat.access.revoke(g.id);
      return { messages: [] };
    });
    await expect(request('history', {}, g.token)).rejects.toThrow(Denied);
  });
  it('prevents foreign origins and untrusted paths', async () => {
    const { chat } = setup();
    const s = await serve(chat, '.');
    try {
      for (const origin of ['https://other.example', s.origin]) {
        const r = await fetch(s.origin + '/api', {
          method: 'POST',
          headers: { origin, 'content-type': 'application/json', 'x-clawket': '1' },
          body: '{"op":"request"}',
        });
        expect(r.status).toBe(origin === s.origin ? 200 : 403);
        expect(r.headers.get('x-robots-tag')).toBe('noindex, nofollow, noarchive');
        expect(r.headers.get('cache-control')).toBe('no-store');
      }
      expect((await fetch(s.origin + '/host.mjs')).status).toBe(403);
    } finally {
      s.close();
    }
  });
  it('never hands an Agent a command it would read as a message, whoever sends it', async () => {
    const expected: Record<Backend, [sent: string[], refused: string[]]> = {
      openclaw: [['/status', '/think high', '/fast', '/verbose', '/model x'], []],
      hermes: [['/think high', '/reasoning on', '/fast', '/model x'], ['/status', '/verbose']],
      'claude-code': [['/compact', '/context', '/my-command', '/status'], ['/think high', '/reasoning', '/fast on', '/model x']],
      codex: [['/usr/bin/env', 'use /think'], ['/think', '/reasoning high', '/fast', '/status', '/model x']],
      pi: [['/skill:notes', '/status'], ['/think high', '/fast', '/model x']],
      'deepseek-harness': [['/notes', '/status'], ['/think high', '/fast', '/model x']],
    };
    expect(Object.keys(expected).sort()).toEqual(Object.keys(names).sort());
    for (const [backend, [sent, refused]] of Object.entries(expected) as [Backend, [string[], string[]]][]) {
      expect(sent.map((text) => unsentCommand(text, backend))).toEqual(sent.map(() => undefined));
      expect(refused.map((text) => unsentCommand(text, backend))).toEqual(refused.map((text) => text.split(' ')[0]));
    }
    const { request, rpc, chat, guest } = setup('claude-code');
    const writer = guest(true);
    for (const token of [chat.access.owner, writer.token]) {
      const send = (text: string) => request('send', { text, nonce: crypto.randomUUID() }, token);
      for (const text of expected['claude-code'][1]) await expect(send(text)).rejects.toThrow(Denied);
      expect(rpc.mock.calls.filter(([, method]) => method === 'chat.send')).toEqual([]);
      await expect(send('/compact')).resolves.toEqual({ status: 'accepted' });
      expect(rpc).toHaveBeenLastCalledWith('codex', 'chat.send', expect.objectContaining({ text: '/compact' }));
      rpc.mockClear();
    }
  });
  it('gives a refused sender the fixed code alone, and a read-only visitor nothing', async () => {
    const { chat, rpc, guest } = setup();
    const writer = guest(true);
    const reader = guest();
    const call = rpc.getMockImplementation()!;
    let failure: object = Object.assign(Error('/Users/private'), { code: 'send_settings_unconfirmed' });
    rpc.mockImplementation(async (id, method, params) => {
      if (method === 'chat.send') throw failure;
      return call(id, method, params);
    });
    const s = await serve(chat, '.');
    const send = async (token: string) => {
      const r = await fetch(s.origin + '/api', {
        method: 'POST',
        headers: {
          origin: s.origin, 'content-type': 'application/json', 'x-clawket': '1', authorization: 'Bearer ' + token,
        },
        body: JSON.stringify({ op: 'send', ...scope, text: 'hi', nonce: crypto.randomUUID() }),
      });
      return [r.status, await r.json()];
    };
    const sends = () => rpc.mock.calls.filter(([, method]) => method === 'chat.send').length;
    try {
      for (const token of [chat.access.owner, writer.token]) {
        expect(await send(token)).toEqual([409, { error: 'send_settings_unconfirmed' }]);
      }
      expect(sends()).toBe(2);
      expect(await send(reader.token)).toEqual([403, { error: 'unavailable' }]);
      expect(sends()).toBe(2);
      failure = Object.assign(Error('/Users/private'), { code: 'request_failed' });
      expect(await send(chat.access.owner)).toEqual([409, { error: 'unavailable' }]);
    } finally {
      s.close();
    }
  });
});
describe('actions', () => {
  it('checks live approval IDs and never sends persistent consent', async () => {
    const { request, rpc } = setup();
    for (const args of [
      { ref: 'a', decision: 'allow-always' },
      { ref: 'x', decision: 'deny' },
      { ref: 'a', decision: 'deny', key: '2' },
    ]) {
      await expect(request('approve', args)).rejects.toThrow(Denied);
    }
    await request('approve', { ref: 'a', decision: 'allow-once' });
    expect(rpc).toHaveBeenLastCalledWith('codex', 'approvals.resolve', { id: 'a', decision: 'allow-once' });
    await request('answer', { ref: 'q', answer: { value: 'ok', sessionKey: '2' } });
    expect(rpc).toHaveBeenLastCalledWith(
      'codex',
      'questions.respond',
      expect.objectContaining({ sessionKey: '1', value: 'ok' }),
    );
  });
  it('rejects retired or expired IDs without deciding the new request in the same chat', async () => {
    const { rpc, request } = setup();
    const call = rpc.getMockImplementation()!;
    rpc.mockImplementation(async (id, method, params) => {
      if (method === 'approvals.list') return [
        { sessionKey: '2', approval: { kind: 'exec', id: 'old' } },
        { sessionKey: '1', approval: { kind: 'exec', id: 'expired', expiresAtMs: 0 } },
        { sessionKey: '1', approval: { kind: 'exec', id: 'new', expiresAtMs: null } },
      ];
      if (method === 'questions.list') return [
        { id: 'expired', kind: 'confirm', expiresAtMs: Date.now() - 1 },
        { id: 'current', kind: 'confirm' },
      ];
      return call(id, method, params);
    });
    for (const ref of ['old', 'expired']) {
      await expect(request('approve', { ref, decision: 'allow-once' })).rejects.toMatchObject({ code: 'request_ended' });
      await expect(request('answer', { ref, answer: { confirmed: true } })).rejects.toMatchObject({ code: 'request_ended' });
    }
    await expect(request('history')).resolves.toMatchObject({
      approvals: [{ id: 'new' }], questions: [{ id: 'current' }], partial: false,
    });
    const decisions = () => rpc.mock.calls.filter(([, method]) => ['approvals.resolve', 'questions.respond'].includes(method));
    expect(decisions()).toEqual([]);
    await request('approve', { ref: 'new', decision: 'deny' });
    expect(decisions()).toEqual([['codex', 'approvals.resolve', { id: 'new', decision: 'deny' }]]);
  });
  it('never turns a failed lookup, a lost connection or denied access into a request change', async () => {
    const { chat, rpc, request, guest } = setup();
    const args = { ref: 'a', decision: 'deny' };
    const call = rpc.getMockImplementation()!;
    let disconnect = false;
    rpc.mockImplementation(async (id, method, params) => {
      if (method !== 'approvals.list') return call(id, method, params);
      if (!disconnect) throw Error('offline');
      chat.disconnected(id);
      return [];
    });
    const denied = async (token?: string) => {
      const error = await request('approve', args, token).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(Denied);
      expect(error).not.toHaveProperty('code');
    };
    await denied(guest(true).token);
    await denied(guest(false).token);
    expect(rpc.mock.calls.some(([, method]) => method === 'approvals.list')).toBe(false);
    await denied();
    disconnect = true;
    await denied();
    expect(rpc.mock.calls.some(([, method]) => method === 'approvals.resolve')).toBe(false);
  });
  it('negotiates queue independently of normal send and preserves the receipt', async () => {
    const { hold, request, rpc } = setup();
    const input = { nonce: crypto.randomUUID(), text: 'follow up' };
    await request('send', input);
    hold();
    await expect(request('send', input)).rejects.toThrow(Denied);
    expect(await request('queue', input)).toEqual({ status: 'queued' });
    expect(rpc).toHaveBeenLastCalledWith('codex', 'chat.queue', {
      sessionKey: '1',
      message: 'follow up',
      idempotencyKey: input.nonce,
    });
    expect(thread(device, { key: '1', source: 'native', canContinue: false } as never, false).mode).toBe(
      'watch',
    );
  });
});

it('isolates slow Agent catalogs without overlapping reads', async () => {
  vi.useFakeTimers();
  let attempts = 0;
  let unblock!: (v: unknown) => void;
  const delayed = new Promise<unknown>((r) => {
    unblock = r;
  });
  const host: Host = {
    inventory: async () => [device, { ...device, backend: 'pi', id: 'pi' }],
    call: async (id, method) => {
      if (id === 'pi' && method === 'sessions.list') {
        attempts++;
        return delayed;
      }
      if (method === 'sessions.list') return [{ key: 'ok' }];
      return [];
    },
    start: async () => device,
    invite: async () => ({ qr: '' }),
    close: async () => {},
  };
  const chat = new Chat(host, { pickDirectory: async () => undefined, openBrowser: () => {} });
  const list = () => chat.handle(chat.access.owner, { op: 'refresh' }, '');
  try {
    for (let i = 0; i < 2; i++) {
      const next = list();
      await vi.advanceTimersByTimeAsync(4001);
      expect(await next).toMatchObject({
        agents: [{ connected: true }, { connected: false, issue: 'timeout' }],
      });
    }
    expect(attempts).toBe(1);
    unblock([{ key: 'pi' }]);
    await vi.advanceTimersByTimeAsync(1);
    expect(await chat.handle(chat.access.owner, { op: 'workspace' }, '')).toMatchObject({
      agents: [{ connected: true }, { connected: true }],
    });
    expect(attempts).toBe(1);
  } finally {
    vi.useRealTimers();
  }
});

it('permits only additional conversations explicitly selected on the desktop', async () => {
  const { chat, request } = setup();
  const first = chat.access.request();
  const other = identity({ id: 'codex', key: '2' });
  for (const additional of [
    [other, other],
    [identity(scope)],
    ['not-a-session'],
    new Array(12).fill(other),
  ]) {
    await expect(request('grant', { grant: first.id, scope: identity(scope), additional })).rejects.toThrow(
      Denied,
    );
  }
  await request('grant', { grant: first.id, scope: identity(scope), additional: [other], write: false });
  const w = await request('workspace', {}, first.token);
  expect(w).toMatchObject({ agents: [{ sessions: [{ key: '1' }, { key: '2' }] }] });
  await expect(request('history', { key: '2' }, first.token)).resolves.toMatchObject({
    messages: [{ text: 'hi' }],
  });
  await expect(
    request('send', { key: '2', text: 'hi', nonce: crypto.randomUUID() }, first.token),
  ).rejects.toThrow(Denied);
  await request('revoke', { grant: first.id });
  await expect(request('history', { key: '2' }, first.token)).rejects.toThrow(Denied);
});
it('pins by opaque local identity across restarts without sharing pins or accepting browser edits', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'pins-'));
  try {
    const path = join(folder, 'bookmarks.json');
    const { rpc } = setup();
    const host: Host = {
      inventory: async () => [device],
      start: async () => device,
      invite: async () => ({ qr: '' }),
      call: rpc,
      close: async () => {},
    };
    const open = () =>
      new Chat(host, {
        reading: new Reading(path),
        pickDirectory: async () => undefined,
        openBrowser: () => {},
      });
    const chat = open();
    const preference = {
      op: 'inbox',
      options: { order: 'oldest', hideRuns: false, showSource: true, ignored: 'private-value' },
    };
    await chat.handle(chat.access.owner, preference, '');
    await expect(
      chat.handle(
        chat.access.owner,
        { ...preference, options: { order: 'constructor', hideRuns: true } },
        '',
      ),
    ).rejects.toThrow(Denied);
    await expect(
      chat.handle(
        chat.access.owner,
        { ...preference, options: { ...preference.options, showSource: 'private-value' } },
        '',
      ),
    ).rejects.toThrow(Denied);
    expect(readFileSync(path, 'utf8')).not.toContain('private-value');
    const pin = { op: 'pin', ...scope, pinned: true };
    await chat.handle(chat.access.owner, pin, '');
    const g = chat.access.request();
    chat.access.allow(g.id, identity(scope), true);
    await expect(chat.handle(g.token, { ...pin, pinned: false }, '')).rejects.toThrow(Denied);
    await expect(chat.handle(chat.access.owner, { ...pin, key: 'missing' }, '')).rejects.toThrow(Denied);
    const guest = await chat.handle(g.token, { op: 'workspace' }, '');
    expect(JSON.stringify(guest)).not.toContain('"pinned"');
    expect(guest).not.toHaveProperty('inbox');
    await expect(chat.handle(g.token, preference, '')).rejects.toThrow(Denied);
    expect(readFileSync(path, 'utf8')).not.toContain('codex');
    const next = open();
    expect(await next.handle(next.access.owner, { op: 'workspace' }, '')).toMatchObject({
      inbox: { order: 'oldest', hideRuns: false, showSource: true },
      agents: [{ sessions: [{ pinned: true }, { pinned: false }] }],
    });
    await next.handle(next.access.owner, { ...pin, pinned: false }, '');
    const last = open();
    expect(await last.handle(last.access.owner, { op: 'workspace' }, '')).toMatchObject({
      agents: [{ sessions: [{ pinned: false }, { pinned: false }] }],
    });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
it('restores only local reading marks without storing prompts or identifiers', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'reading-'));
  try {
    const path = join(folder, 'marks.json');
    const row = {
      ...device,
      sessions: [
        {
          id: 'codex',
          key: 'secret-key',
          title: 'private-title',
          preview: 'private-message',
          mode: 'send' as const,
          active: false,
          updated: 42,
        },
      ],
      projects: [],
      create: false,
      images: false,
    };
    const first = new Reading(path);
    first.project([row]);
    first.read(row.sessions[0]);
    first.flush();
    const snapshot = readFileSync(path, 'utf8');
    for (const value of ['secret-key', 'private-message', 'private-title', 'codex'])
      expect(snapshot).not.toContain(value);
    const reopened = new Reading(path);
    row.sessions[0].updated = 81;
    const [local, remote] = reopened.project([row, { ...row, machine: 'other' }]);
    expect(local.sessions[0]).toMatchObject({ previous: 42, selected: true });
    expect(remote.sessions[0]).not.toHaveProperty('previous');
    reopened.flush();
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
it('uses Gateway transcript offsets, derived titles and Hermes live snapshots without mixing sessions', async () => {
  const call = vi.fn(async (_id: string, m: string, _p: Record<string, unknown>) => {
    if (m === 'agents.list') return { defaultId: 'main', agents: [] };
    if (m === 'sessions.list')
      return { sessions: [{ key: 'key', derivedTitle: 'title', lastMessagePreview: 'text' }] };
    if (m === 'chat.history')
      return {
        messages: [],
        hasMore: true,
        nextOffset: _p.offset ? 100 : 50,
        sessionId: 'physical',
        inFlightRun: { runId: 'r', text: 'busy', sessionAbortable: true },
      };
    return [];
  });
  const host = { call } as unknown as Host;
  const claw: Device = { ...device, id: 'openclaw', backend: 'openclaw' };
  expect((await catalog(host, claw)).sessions.find((t) => t.key === 'key')).toMatchObject({
    direct: 'other',
    title: 'title',
    preview: 'text',
  });
  const first = await history(host, claw, 'key');
  expect(first.cursor).toBeTruthy();
  await expect(history(host, claw, 'other', first.cursor)).rejects.toThrow();
  await history(host, claw, 'key', first.cursor);
  expect(call).toHaveBeenCalledWith('openclaw', 'chat.history', {
    sessionKey: 'key',
    offset: 50,
    limit: 50,
  });
  // An OpenClaw Gateway refuses the Bridge's own calls, which would mark every conversation as partial.
  expect(call.mock.calls.map(([, method]) => method).filter((method) => /question|approval/.test(method))).toEqual([]);
  expect((await history(host, { ...claw, backend: 'hermes' }, 'key')).run).toMatchObject({
    runId: 'r',
    text: 'busy',
    stoppable: true,
  });
  call.mockClear();
  expect((await history(host, { ...claw, backend: 'pi' }, 'key', undefined, true)).partial).toBe(false);
  expect(call).toHaveBeenCalledTimes(1);
});

it('saves automatic connect at once and reports each start in place, owner only', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'auto-'));
  try {
    const { rpc } = setup();
    const waiting: Array<() => void> = [];
    const devices: Device[] = ['codex', 'claude-code'].map((id) => ({
      id, backend: id as Device['backend'], label: id, installed: true, connected: false,
    }));
    const host: Host = {
      inventory: async () => devices,
      start: (id) => new Promise<Device>((done) => waiting.push(() => {
        const d = devices.find((x) => x.id === id)!;
        d.connected = true;
        done(d);
      })),
      invite: async () => ({ qr: '' }),
      call: rpc,
      close: async () => {},
    };
    const chat = new Chat(host, {
      reading: new Reading(join(folder, 'bookmarks.json')),
      pickDirectory: async () => undefined,
      openBrowser: () => {},
    });
    const owner = () => chat.handle(chat.access.owner, { op: 'workspace' }, '') as Promise<Record<string, unknown>>;
    await chat.handle(chat.access.owner, { op: 'autoConnect', enabled: true }, '');
    await vi.waitFor(() => expect(waiting).toHaveLength(1));
    expect(await owner()).toMatchObject({ autoConnect: true, connecting: ['codex', 'claude-code'] });
    const g = chat.access.request();
    chat.access.allow(g.id, identity(scope), false);
    expect(await chat.handle(g.token, { op: 'workspace' }, '')).not.toHaveProperty('connecting');
    waiting[0]();
    await vi.waitFor(() => expect(waiting).toHaveLength(2));
    expect((await owner()).connecting).toEqual(['claude-code']);
    waiting[1]();
    await vi.waitFor(async () => expect(await owner()).not.toHaveProperty('connecting'));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
it('keeps both replies when background work wakes Claude Code after a finished one', async () => {
  const tool = (id: string) => ({ id, role: 'tool', text: '', timestampMs: 1, tool: { name: 'Bash', callId: id, status: 'success' } });
  const rows = (startsTurn: boolean) => [
    { id: 'ask', role: 'user', text: 'Add a filter', timestampMs: 1 },
    tool('c1'),
    { id: 'first', role: 'assistant', text: 'Added.', timestampMs: 2 },
    { ...tool('c2'), ...(startsTurn && { startsTurn }) },
    { id: 'second', role: 'assistant', text: 'Also updated.', timestampMs: 3 },
  ];
  const folded = async (startsTurn: boolean) => {
    const host = { call: async (_id: string, method: string) => (method === 'chat.history' ? { key: 'key', messages: rows(startsTurn) } : []) };
    const page = await history(host as unknown as Host, { ...device, id: 'claude-code', backend: 'claude-code' }, 'key');
    return buildTurns(page.messages, false).map((turn) => turn.folded.map((row) => page.messages[row].id));
  };
  expect(await folded(true)).toEqual([['c1'], ['c2']]);
  // An older Bridge sends no mark: nothing changes.
  expect(await folded(false)).toEqual([['c1', 'first', 'c2']]);
});
