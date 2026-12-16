import { describe, it, expect, vi } from 'vitest';
import { Chat } from '../src/chat';
import { Denied } from '../src/access';
import { historyOverlap, gatewayTimeline, withEcho } from '../src/transcript';
import { catalog, history } from '../src/conversations';
import { identity, type Device, type Host, type Workspace } from '../src/model';

function fixture(
  backend: 'openclaw' | 'hermes' = 'openclaw',
  roster: unknown = { defaultId: 'main' },
  multi = true,
) {
  const d: Device = { id: backend, backend, label: backend, installed: true, connected: true };
  const sessions: Record<string, unknown>[] = [];
  const call = vi.fn(async (_: string, method: string, params: Record<string, unknown>): Promise<unknown> => {
    switch (method) {
      case 'health':
        return { status: 'ok', capabilities: multi ? ['hermes.multi-session.v2'] : [] };
      case 'agents.list':
        if (!roster) throw Error();
        return roster;
      case 'sessions.list':
        return { sessions };
      case 'sessions.create': {
        const session = { key: 'new' };
        sessions.push(session);
        return { session };
      }
      case 'chat.history':
        return {
          key: params.sessionKey,
          messages: [{ role: 'assistant', content: [{ type: 'text', text: 'hello' }] }],
        };
      case 'chat.send':
        return { runId: 'one' };
      default:
        throw Error();
    }
  });
  const host: Host = {
    inventory: async () => [d],
    start: async () => d,
    invite: async () => ({ qr: 'test' }),
    call,
    close: async () => {},
  };
  const chat = new Chat(host, { pickDirectory: async () => undefined, openBrowser: () => {} });
  const request = (op: string, p = {}, token = chat.access.owner) =>
    chat.handle(token, { op, id: d.id, ...p }, '');
  return { host, d, sessions, call, request, chat, read: () => catalog(host, d) };
}
const nonce = 'abcd1234-abcd-abcd-abcd-abcd12345678';

describe('inbox activity time', () => {
  it('ignores OpenClaw bookkeeping and notices an incoming message after the last reply', async () => {
    const { sessions, request, call } = fixture();
    const row = { key: 'agent:main:main', updatedAt: 400, lastInteractionAt: 300 };
    sessions.push(row, { key: 'agent:main:quiet', updatedAt: 700 });
    const times = async () => ((await request('refresh')) as Workspace).agents[0].sessions.map((t) => t.updated);
    expect(await times()).toEqual([300, 0]);
    row.updatedAt = 500;
    expect(await times()).toEqual([300, 0]);
    Object.assign(row, { lastActivityAt: 550, updatedAt: 600 });
    expect(await times()).toEqual([550, 0]);
    Object.assign(row, { lastInteractionAt: 610, updatedAt: 620 });
    expect(await times()).toEqual([610, 0]);
    expect(call.mock.calls.filter(([, method]) => method === 'sessions.list')).toHaveLength(4);
    expect(call.mock.calls.some(([, method]) => method === 'chat.history')).toBe(false);
  });

  it('keeps the clock through partial catalogs until this connection is retired', async () => {
    const { sessions, request, chat, d } = fixture();
    const row = { key: 'agent:main:main', updatedAt: 700 };
    const time = async () => ((await request('refresh')) as Workspace).agents[0].sessions[0].updated;
    sessions.push(row);
    expect(await time()).toBe(700);
    sessions.push({ key: 'agent:main:other', lastActivityAt: 90 });
    expect(await time()).toBe(0);
    sessions.length = 0;
    chat.invalidate();
    expect(await time()).toBe(0);
    sessions.push(row);
    chat.disconnected('hermes');
    expect(await time()).toBe(0);
    chat.disconnected(d.id);
    expect(await time()).toBe(700);
  });

  it('keeps two Gateways independent and returns only the granted thread to a browser', async () => {
    const { host, d, sessions, request, chat, call } = fixture();
    const key = 'agent:main:main';
    const other = { ...d, id: 'second' };
    sessions.push({ key, updatedAt: 90 }, { key: 'agent:main:other', lastActivityAt: 20 });
    host.inventory = async () => [d, other];
    host.call = async (id, method, params) =>
      id === other.id && method === 'sessions.list' ? [{ key, updatedAt: 80 }] : call(id, method, params);
    const { agents } = (await request('workspace')) as Workspace;
    expect(agents.map((a) => a.sessions[0].updated)).toEqual([0, 80]);
    const grant = chat.access.request();
    chat.access.allow(grant.id, identity({ id: d.id, key }), false);
    await expect(request('workspace', {}, grant.token)).resolves.toMatchObject({
      write: false,
      agents: [{ id: d.id, sessions: [{ key, updated: 0 }] }],
    });
  });

  it('cannot carry a delayed old catalog into a replacement host', async () => {
    const { host, sessions, request, chat, call } = fixture();
    const key = 'agent:main:main';
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    let notify!: () => void;
    const started = new Promise<void>((resolve) => { notify = resolve; });
    host.call = async (id, method, params) => {
      if (method !== 'sessions.list') return call(id, method, params);
      host.call = call;
      notify();
      await pending;
      return [{ key, lastInteractionAt: 20 }];
    };
    const first = request('workspace');
    await started;
    chat.disconnected();
    sessions.push({ key, updatedAt: 40 });
    release();
    await expect(first).resolves.toMatchObject({ agents: [{ sessions: [{ key, updated: 40 }] }] });
  });

  it('respects Hermes activity, an explicit empty time and older Bridge timestamps', async () => {
    const { sessions, read } = fixture('hermes');
    sessions.push(
      { key: 'main', updatedAt: 80, lastActivityAt: 10, lastInteractionAt: 70 },
      { key: 'empty', updatedAt: 90, lastActivityAt: null },
      { key: 'older', updatedAt: 60 },
    );
    expect((await read()).sessions.map((t) => t.updated)).toEqual([10, 0, 60]);
  });
});

describe('direct chat', () => {
  it('uses the qualified main key for display and sending, even when missing from recent history', async () => {
    const key = 'agent:artist:desk';
    const { request, call } = fixture('openclaw', {
      defaultId: 'writer', mainKey: key,
      agents: [{ id: 'writer', name: 'Bento' }, { id: 'artist', name: 'Studio', identity: { name: ' Kite ' } }],
    });
    const { agents } = await request('workspace') as Workspace;
    expect(agents[0].sessions).toMatchObject([{ key, direct: 'main', title: 'Kite', openClawName: 'Kite' }]);
    expect(call.mock.calls.filter(([, op]) => op === 'agents.list')).toHaveLength(1);
    expect(call.mock.calls.map(([, op]) => op)).not.toContain('agent.identity.get');
    await expect(request('send', { key, text: 'hello', nonce })).resolves.toEqual({ status: 'accepted' });
    expect(call).toHaveBeenCalledWith('openclaw', 'chat.send', {
      sessionKey: key, message: 'hello', deliver: false, idempotencyKey: nonce,
    });
  });
  it.each([true, false])('projects only the granted name and leaves the session title and access intact, write=%s', async (write) => {
    const { sessions, chat, request } = fixture('openclaw', {
      defaultId: 'main', agents: [
        { id: 'main', name: 'Kite' }, { id: 'private', name: 'Secret' },
        { id: 'editor', name: ' Bento ', identity: { name: 'ASSISTANT', avatar: '/private/portrait' } },
      ],
    });
    const key = 'agent:editor:day';
    sessions.push({ key: 'agent:main:main', title: 'Yesterday' },
      { key, agentId: 'editor', kind: 'direct', title: 'Weekend' }, { key: 'agent:private:main' });
    const g = chat.access.request();
    chat.access.allow(g.id, identity({ id: 'openclaw', key }), write);
    const scope = await request('workspace', {}, g.token) as Workspace;
    expect(scope.write).toBe(write);
    expect(scope.agents[0].sessions).toMatchObject([{ key, title: 'Weekend', direct: 'other', openClawName: 'Bento' }]);
    expect(JSON.stringify(scope)).not.toMatch(/Kite|Yesterday|Secret|private|portrait|ASSISTANT/);
    await expect(request('history', { key: 'agent:main:main' }, g.token)).rejects.toThrow(Denied);
    if (!write) await expect(request('send', { key, text: 'hi', nonce }, g.token)).rejects.toThrow(Denied);
  });
  it('never guesses a recipient from a recent title, duplicate roster, conflicting id or background row', async () => {
    const { sessions, read } = fixture('openclaw', {
      defaultId: 'main', agents: [
        { id: 'main', name: 'Kite' }, { id: 'main', name: 'Twins' },
        { id: 'e', name: 'Bento' }, { id: 'private', identity: { name: ' Assistant ' } },
      ],
    });
    sessions.push({ key: 'agent:main:main', title: 'Task', agentId: 'main' },
      { key: 'agent:e:main', agentId: 'main' }, { key: 'agent:e:cron:a' },
      { key: 'agent:e:subagent:b' }, { key: 'agent:e:room', kind: 'group' },
      { key: 'agent:e:', title: 'Bento' }, { key: 'agent:private:main' }, { key: 'agent:unknown:main' });
    const rows = (await read()).sessions;
    expect(rows).toHaveLength(8);
    expect(rows[0]).toMatchObject({ title: 'OpenClaw', direct: 'main' });
    expect(rows.every((row) => !row.openClawName)).toBe(true);
  });
  it('opens a fresh default target without allocating a session or requiring a directory', async () => {
    const { request, call } = fixture('openclaw', { defaultId: 'lucy', mainKey: 'Desk' });
    await expect(request('start')).resolves.toEqual({ id: 'openclaw' });
    const state = (await request('workspace')) as Workspace;
    const key = 'agent:lucy:desk';
    expect(state.agents[0].sessions).toMatchObject([
      { key, direct: 'main', mode: 'send', title: 'OpenClaw' },
    ]);
    await expect(request('history', { key })).resolves.toMatchObject({ messages: [{ text: 'hello' }] });
    await expect(request('send', { key, text: 'hello', nonce })).resolves.toEqual({ status: 'accepted' });
    expect(call).toHaveBeenCalledWith('openclaw', 'chat.send', {
      message: 'hello',
      sessionKey: key,
      idempotencyKey: nonce,
      deliver: false,
    });
    expect(call.mock.calls.map((c) => c[1])).not.toContain('projects.list');
    expect(call.mock.calls.map((c) => c[1])).not.toContain('sessions.create');
  });
  it('projects tools, mixed prose, attachments and private-only blocks without blank bubbles', async () => {
    const { host, d, call } = fixture();
    const thought = { type: 'thinking', text: 'private detail' };
    call.mockResolvedValueOnce({
      messages: [
        {
          role: 'assistant',
          content: [thought, { type: 'toolCall', id: 'a', name: 'read', arguments: { file: 'a' } }],
          timestamp: 123,
          __openclaw: { id: 'one' },
        },
        {
          role: 'custom',
          content: [
            { type: 'toolCall', id: 'b', name: 'check' },
            {
              type: 'toolResult',
              toolName: 'check',
              toolCallId: 'b',
              isError: true,
              content: [{ type: 'text', text: 'failed' }],
            },
          ],
        },
        {
          role: 'toolResult',
          toolCallId: 'a',
          toolName: 'read',
          isError: false,
          content: [{ type: 'text', text: 'ok' }],
        },
        { role: 'assistant', content: [thought, { type: 'text', text: '  ' }] },
        {
          role: 'assistant',
          content: [
            { type: 'text', text: 'Hello' },
            thought,
            { type: 'tool_use', id: 'c', name: 'check', input: { n: 1 } },
          ],
        },
        { role: 'user', content: '', attachments: [{ type: 'file', name: 'a' }] },
        { role: 'user', content: 'not displayed', display: false },
      ],
    });
    const { messages } = await history(host, d, 'key');
    expect(JSON.stringify(messages)).not.toContain('private detail');
    const timeline = gatewayTimeline(messages);
    expect(timeline).toMatchObject([
      {
        role: 'tool',
        timestampMs: 123,
        tool: { name: 'read', status: 'success', input: { file: 'a' }, output: 'ok' },
      },
      { role: 'tool', tool: { name: 'check', status: 'error', output: 'failed' } },
      { role: 'assistant', text: 'Hello' },
      { role: 'tool', tool: { status: 'unknown', input: { n: 1 } } },
      { role: 'user', attachments: [{ name: 'a' }] },
    ]);
  });
  it('preserves embedded files and older tool block spellings without exposing ticket URLs', async () => {
    const { host, d, call } = fixture();
    call.mockResolvedValueOnce({
      messages: [
        {
          role: 'assistant',
          content: [{ type: 'image', artifactId: 'image-7', mimeType: 'image/png', uri: 'private-ticket' }],
        },
        {
          role: 'assistant',
          content: [
            { type: 'text', text: 'report' },
            {
              type: 'attachment',
              attachment: { fileName: 'report.txt', source: { media_type: 'text/plain', data: 'eA==' } },
            },
          ],
        },
        {
          role: 'assistant',
          content: [
            { type: 'toolcall', tool_call_id: 'r', name: 'read', arguments: { path: 'file' } },
            { type: 'tool_result', tool_call_id: 'r', is_error: false, output: 'ok' },
          ],
        },
      ],
    });
    const { messages } = await history(host, d, 'key');
    expect(JSON.stringify(messages)).not.toContain('private-ticket');
    expect(gatewayTimeline(messages)).toMatchObject([
      { role: 'assistant', attachments: [{ type: 'image', artifactId: 'image-7' }] },
      { text: 'report', attachments: [{ name: 'report.txt', content: 'eA==', mimeType: 'text/plain' }] },
      { role: 'tool', tool: { name: 'read', input: { path: 'file' }, output: 'ok', status: 'success' } },
    ]);
  });
  it('retains overlapping rows but resets paging after sleep or a transcript change', async () => {
    const { host, d, call } = fixture();
    const page = async (start: number, sessionId = 'a') => {
      call.mockResolvedValueOnce({
        sessionId,
        messages: Array.from({ length: 50 }, (_, i) => ({
          __openclaw: { id: String(start + i) },
          role: 'assistant',
          content: 'same',
        })),
      });
      return history(host, d, 'key');
    };
    const initial = await page(51);
    expect(historyOverlap(initial, await page(51))).toBe(0);
    expect(historyOverlap(initial, await page(100))).toBe(49);
    expect(historyOverlap(initial, await page(101))).toBe(-1);
    expect(historyOverlap(initial, await page(51, 'b'))).toBe(-1);
  });
  it('joins real offset windows without sending a sessionId, merging a split tool only once', async () => {
    const { host, d, call } = fixture();
    const row = { role: 'assistant', content: 'identical', __openclaw: { id: 'shared' } };
    call.mockResolvedValueOnce({
      sessionId: 'p',
      hasMore: true,
      nextOffset: 50,
      messages: [
        row,
        {
          role: 'toolResult',
          toolCallId: 'step',
          toolName: 'read',
          content: 'complete',
          __openclaw: { id: 'end' },
        },
      ],
    });
    const first = await history(host, d, 'key');
    call.mockResolvedValueOnce({
      sessionId: 'p',
      hasMore: false,
      messages: [
        { ...row, __openclaw: { id: 'another' } },
        {
          role: 'assistant',
          content: [{ type: 'toolCall', id: 'step', name: 'read' }],
          __openclaw: { id: 'start' },
        },
        row,
      ],
    });
    const earlier = await history(host, d, 'key', first.cursor);
    expect(call).toHaveBeenCalledWith('openclaw', 'chat.history', {
      sessionKey: 'key',
      limit: 50,
      offset: 50,
    });
    expect(earlier.transcript).toBe(first.transcript);
    expect(earlier.cursor).toBeUndefined();
    expect(gatewayTimeline([...earlier.messages, ...first.messages])).toMatchObject([
      { text: 'identical' },
      { tool: { name: 'read', output: 'complete' } },
      { text: 'identical' },
    ]);
    for (const bad of [
      { sessionId: 'other' },
      { sessionId: 'p', sessionKey: 'other' },
      {},
      { sessionId: 'p', nextOffset: 50, hasMore: true },
    ]) {
      call.mockResolvedValueOnce({ ...bad, messages: [] });
      await expect(history(host, d, 'key', first.cursor)).rejects.toThrow();
    }
  });
  it('matches OpenClaw transcript user IDs to one local echo without hiding a repeated prompt', async () => {
    const { host, d, call } = fixture();
    const key = 'agent:main:main';
    const next = '12345678-aaaa-bbbb-cccc-000011112222';
    const row = { role: 'user', content: 'same', idempotencyKey: nonce + ':user' };
    const raw = {
      messages: [
        row,
        { ...row, role: 'assistant', content: 'reply' },
        { ...row, idempotencyKey: 'custom:user' },
      ],
    };
    call.mockResolvedValueOnce(raw);
    const { messages } = await history(host, d, key);
    expect(messages.map((m) => m.idempotencyKey)).toEqual([nonce, nonce + ':user', 'custom:user']);
    expect(withEcho(messages, { text: 'same', nonce })).toBe(messages);
    expect(withEcho(messages, { text: 'same', nonce: next })).toHaveLength(4);
    call.mockResolvedValueOnce(raw);
    expect((await history(host, { ...d, backend: 'hermes' }, 'main')).messages[0].idempotencyKey).toBe(
      nonce + ':user',
    );
  });
  it('deduplicates a fully scoped main, preserving its state and read-only restrictions', async () => {
    const key = 'agent:one:home';
    const { sessions, read } = fixture('openclaw', { defaultId: 'one', mainKey: key });
    sessions.push(
      { key: 'agent:two:main', updatedAt: 9 },
      { key: 'agent:one:cron:task', updatedAt: 8 },
      { key, title: 'Old title', lastMessagePreview: 'hi', updatedAt: 4, canContinue: false },
    );
    expect((await read()).sessions).toMatchObject([
      { key, direct: 'main', title: 'OpenClaw', updated: 4, preview: 'hi', mode: 'watch' },
      { direct: 'other' },
      { direct: 'other', mode: 'watch' },
    ]);
  });
  it('keeps main accessible beyond the recent page and never routes to a scheduled task', async () => {
    const { sessions, read, request } = fixture();
    for (let i = 0; i < 200; i++) sessions.push({ key: 'agent:main:cron:' + i, kind: 'cron' });
    const rows = (await read()).sessions;
    expect(rows.filter((t) => t.direct === 'main').map((t) => t.key)).toEqual(['agent:main:main']);
    await expect(request('send', { key: 'agent:another:main', text: 'hi', nonce })).rejects.toThrow(Denied);
  });
  it('keeps listed history but never guesses the default after a roster failure', async () => {
    const { sessions, read, request, call } = fixture('openclaw', null);
    sessions.push({ key: 'agent:other:main', title: 'Other chat' });
    const a = await read();
    expect(a).toMatchObject({ issue: 'main_unavailable', create: false });
    expect(a.sessions.map((t) => t.key)).toEqual(['agent:other:main']);
    await expect(request('send', { key: 'agent:main:main', text: 'hello', nonce })).rejects.toThrow(Denied);
    await expect(request('create')).rejects.toThrow(Denied);
    expect(call.mock.calls.map((c) => c[1])).not.toContain('chat.send');
  });
  it('only allocates an extra session on explicit request, scoped to the configured Agent', async () => {
    const { request, call } = fixture('openclaw', { defaultId: 'writer' });
    await expect(request('create', { agentId: 'different' })).resolves.toMatchObject({ key: 'new' });
    expect(call).toHaveBeenCalledWith('openclaw', 'sessions.create', { agentId: 'writer' });
    await expect(request('create', { projectId: 'unknown' })).rejects.toThrow(Denied);
  });
  it.each([true, false])('uses Hermes main with multi-session=%s', async (multi) => {
    const { read, call, request } = fixture('hermes', {}, multi);
    const a = await read();
    expect(a.sessions).toMatchObject([{ key: 'main', direct: 'main', mode: 'send' }]);
    expect(a.create).toBe(multi);
    expect(call.mock.calls.map((c) => c[1])).not.toContain('agents.list');
    if (multi) {
      await request('create');
      expect(call).toHaveBeenCalledWith('hermes', 'sessions.create', {});
    } else expect(call.mock.calls.map((c) => c[1])).not.toContain('sessions.list');
    await request('send', { key: 'main', text: 'hello', nonce });
    expect(call).toHaveBeenCalledWith('hermes', 'chat.send', {
      message: 'hello',
      sessionKey: 'main',
      idempotencyKey: nonce,
    });
  });
  it('requires an explicit local first send to start independent Hermes main, and separates old grants', async () => {
    const { sessions, request, chat, read } = fixture('hermes');
    sessions.push({ key: 'main', source: 'native' }, { key: 'other', source: 'native' });
    const [main, other] = (await read()).sessions;
    expect(main).toMatchObject({ mode: 'watch', canStartMain: true });
    expect(other.canStartMain).toBeUndefined();
    const g = chat.access.request();
    chat.access.allow(g.id, identity(main), true);
    const message = { key: 'main', text: 'hello', nonce };
    await expect(request('send', message)).rejects.toThrow(Denied);
    await expect(request('send', { ...message, startMain: true }, g.token)).rejects.toThrow(Denied);
    await expect(request('send', { ...message, startMain: true, key: 'other' })).rejects.toThrow(Denied);
    await expect(request('send', { ...message, startMain: true })).resolves.toEqual({ status: 'accepted' });
    sessions[0].source = 'bridge';
    await expect(request('history', { key: 'main' }, g.token)).rejects.toThrow(Denied);
    expect((await read()).sessions[0].mode).toBe('send');
  });
  it('rechecks native Hermes main after history even when another sender replaced it without a catalog event', async () => {
    const { sessions, request, chat, read, call } = fixture('hermes');
    sessions.push({ key: 'main', source: 'native' });
    const [native] = (await read()).sessions;
    const grant = chat.access.request();
    chat.access.allow(grant.id, identity(native), false);
    const get = () => request('history', { key: 'main' }, grant.token);
    await expect(get()).resolves.toMatchObject({ messages: [{ text: 'hello' }] });
    call.mockImplementationOnce(async (_, method) => {
      expect(method).toBe('chat.history');
      sessions[0].source = 'bridge';
      return { messages: [{ role: 'assistant', content: 'private replacement' }] };
    });
    await expect(get()).rejects.toThrow(Denied);
    expect(() => chat.access.get(grant.token)).toThrow(Denied);
    await expect(request('workspace')).resolves.toMatchObject({ agents: [{ sessions: [{ mode: 'send' }] }] });
  });

  it('does not manufacture a main chat inside secondary-only browser grants', async () => {
    const { sessions, chat, request } = fixture();
    sessions.push({ key: 'other' });
    const g = chat.access.request();
    chat.access.allow(g.id, identity({ id: 'openclaw', key: 'other' }), true);
    const state = (await request('workspace', {}, g.token)) as Workspace;
    expect(state.agents[0].sessions.map((t) => t.key)).toEqual(['other']);
    await expect(request('history', { key: 'agent:main:main' }, g.token)).rejects.toThrow(Denied);
    await expect(request('create', {}, g.token)).rejects.toThrow(Denied);
  });
});
