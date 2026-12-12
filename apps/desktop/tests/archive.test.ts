import { describe, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { Chat } from '../src/chat';
import { Denied } from '../src/access';
import { gatewayMessages } from '../src/conversations';
import { bridgeReset, gatewayTimeline } from '../src/transcript';
import { previousIds } from '../src/previous';
import { identity, type History, type HistoryMatches, type Host } from '../src/model';

const key = 'agent:one:main';
const scope = { id: 'openclaw', key };
const text = (id: string, content: string) => ({ role: 'assistant', content, __openclaw: { id } });
const reset = {
  role: 'system',
  content: [{ type: 'text', text: 'Reset' }],
  __openclaw: { id: 'cut', kind: 'reset', seq: 96 },
};
function hostForTest() {
  const before = vi.fn(async () => ['prior']);
  const earlier = {
    sessionKey: key,
    sessionId: 'same',
    messages: [text('older', 'on Sunday'), text('prior', 'on Monday')],
    inFlightRun: { runId: 'r', text: 'not historical' },
  };
  const tail = {
    sessionKey: key,
    sessionId: 'same',
    hasMore: false,
    messages: [reset, text('new', 'Tuesday')],
  };
  const search = {
    results: [
      {
        sessionKey: key,
        sessionId: 'same',
        messageId: 'prior',
        role: 'assistant',
        snippet: 'on Monday',
        timestamp: 101,
      },
      { sessionKey: 'another', sessionId: 'wrong', messageId: 'x', snippet: 'private', role: 'user' },
    ],
    indexing: true,
  };
  const rpc = vi.fn(async (_id: string, m: string, p: Record<string, unknown>): Promise<unknown> => {
    if (m === 'sessions.list') return { sessions: [{ key }, { key: 'another' }] };
    if (m === 'agents.list') return { defaultId: 'one' };
    if (m === 'sessions.search') return search;
    if (m === 'chat.history') return p.messageId ? earlier : tail;
    return {};
  });
  const host = {
    inventory: async () => [
      { id: 'openclaw', backend: 'openclaw', installed: true, connected: true, label: 'Agent' },
    ],
    previous: before,
    call: rpc,
  } as unknown as Host;
  const chat = new Chat(host, { pickDirectory: async () => undefined, openBrowser() {} });
  const request = (op: string, args = {}, token = chat.access.owner) =>
    chat.handle(token, { op, ...scope, ...args }, '');
  const guest = chat.access.request();
  chat.access.allow(guest.id, identity(scope), true);
  return { chat, request, before, rpc, guest, earlier, tail };
}

describe('Gateway context boundaries', () => {
  it('renders only typed system boundaries, keeps literal user messages, and does not drop sibling projections', () => {
    const rows = gatewayMessages([
      reset,
      { ...reset, role: 'user', __openclaw: { id: 'ordinary', kind: 'reset' } },
      text('a', 'A'),
      text('a', 'B'),
      { ...reset, __openclaw: { id: 'c', kind: 'compaction' } },
    ]);
    expect(gatewayTimeline([...rows, ...rows])).toMatchObject([
      { boundary: 'reset' },
      { role: 'user', text: 'Reset' },
      { text: 'A' },
      { text: 'B' },
      { boundary: 'compaction' },
    ]);
    expect(rows[1].boundary).toBeUndefined();
  });
  it('fills messages written elsewhere before reset without splicing two disjoint pages', () => {
    const row = (id: string) => ({ id: 'gw:' + id, text: 'same', role: 'user' as const });
    const old = ['yesterday', 'sunday', 'before-sleep'].map(row);
    const earlier = ['sunday', 'before-sleep', 'other-device'].map(row);
    expect(bridgeReset(old, earlier)).toEqual({ keptPrefix: true, rows: [...old, row('other-device')] });
    const distant = [row('much-later')];
    expect(bridgeReset(old, distant)).toEqual({ keptPrefix: false, rows: distant });
    expect(bridgeReset([], earlier).rows).toEqual(earlier);
    expect(bridgeReset(old, []).rows).toEqual([]);
  });
  it('opens the previous window only from a locally issued anchor, without replaying current run actions', async () => {
    const { request, before, rpc, guest } = hostForTest();
    const page = (await request('history')) as History;
    expect(page.cursor).toMatch(/^archive:/);
    const guestPage = (await request('history', {}, guest.token)) as History;
    expect(guestPage.cursor).toBeUndefined();
    expect(guestPage.before).toBeUndefined();
    for (const bad of ['archive:forged', page.cursor])
      await expect(request('history', { cursor: bad }, guest.token)).rejects.toThrow(Denied);
    await expect(request('history', { key: 'another', cursor: page.cursor })).rejects.toThrow();
    await expect(request('history', { cursor: 'archive:forged' })).rejects.toThrow();
    expect(before).not.toHaveBeenCalled();
    const history = (await request('history', { cursor: page.cursor })) as History;
    expect(history.transcript).toBe(page.transcript);
    expect(history.messages.map((m) => m.text)).toEqual(['on Sunday', 'on Monday']);
    expect(history.cursor).not.toBe(page.cursor);
    expect(history.run).toBeUndefined();
    expect(before).toHaveBeenCalledWith(key, 'same', 'cut');
    expect(rpc).toHaveBeenLastCalledWith('openclaw', 'chat.history', {
      sessionKey: key,
      sessionId: 'same',
      messageId: 'prior',
      limit: 50,
    });
  });
  it('resumes older pagination only after the new connection confirms the same physical transcript', async () => {
    const { request, chat } = hostForTest();
    const page = (await request('history')) as History;
    chat.disconnected('codex');
    await expect(request('history', { cursor: page.cursor })).resolves.toMatchObject({
      messages: [{ text: 'on Sunday' }, { text: 'on Monday' }],
    });
    chat.disconnected('openclaw');
    await expect(request('history', { cursor: page.cursor, epoch: 2 })).rejects.toThrow(Denied);
    await request('history', { epoch: 2 });
    await expect(request('history', { epoch: 2, cursor: page.cursor })).resolves.toMatchObject({
      messages: [{ text: 'on Sunday' }, { text: 'on Monday' }],
    });
  });
  it('stops on the first record, ignores a substituted latest window and rejects changed provenance', async () => {
    const { request, before, earlier, tail } = hostForTest();
    const { cursor } = (await request('history')) as History;
    before.mockResolvedValueOnce([]);
    expect(await request('history', { cursor })).toMatchObject({ messages: [] });
    Object.assign(earlier, { messages: tail.messages });
    await expect(request('history', { cursor })).rejects.toMatchObject({ code: 'archive_unavailable' });
    earlier.sessionId = 'another';
    await expect(request('history', { cursor })).rejects.toMatchObject({ code: 'history_changed' });
    earlier.sessionId = 'same';
    earlier.sessionKey = 'other';
    await expect(request('history', { cursor })).rejects.toMatchObject({ code: 'history_changed' });
  });
  it('restores tools omitted between the retained rows of a reset tail', async () => {
    const { request, before, earlier, tail, rpc } = hostForTest();
    before.mockResolvedValueOnce(['b', 'tool', 'a', 'prior']);
    tail.messages.unshift(text('a', 'question'), text('b', 'answer'));
    Object.assign(earlier, {
      messages: [
        text('prior', 'previous'),
        text('a', 'question'),
        {
          __openclaw: { id: 'tool' },
          role: 'toolResult',
          toolName: 'read',
          toolCallId: 'call',
          content: 'ok',
        },
        text('b', 'answer'),
        reset,
      ],
    });
    const page = (await request('history')) as History;
    const previous = (await request('history', { cursor: page.cursor })) as History;
    expect(before).toHaveBeenCalledWith(key, 'same', 'cut');
    expect(rpc).toHaveBeenLastCalledWith(
      'openclaw',
      'chat.history',
      expect.objectContaining({ messageId: 'tool' }),
    );
    expect(
      gatewayTimeline([...previous.messages, ...page.messages]).map((m) => m.tool?.name || m.text),
    ).toEqual(['previous', 'question', 'read', 'answer', 'OpenClaw 已开始新的上下文', 'Tuesday']);
  });
  it('keeps paging past a full historical window ending in a second reset', async () => {
    const { request, before, earlier } = hostForTest();
    const head = (await request('history')) as History;
    const middle = (await request('history', { cursor: head.cursor })) as History;
    before.mockResolvedValueOnce(['e100']);
    const messages = Array.from({ length: 49 }, (_, i) => text('e' + (i + 52), 'prior ' + (i + 52)));
    Object.assign(earlier, {
      messages: [...messages, { ...reset, __openclaw: { id: 'previous-cut', kind: 'reset' } }],
    });
    const prior = (await request('history', { cursor: middle.cursor })) as History;
    expect(before).toHaveBeenLastCalledWith(key, 'same', 'older');
    expect(prior.messages.at(-1)?.boundary).toBe('reset');
    // The previous 18 IDs would all be marked retained if the closing
    // reset were mistaken for the current sparse Gateway window.
    before.mockResolvedValueOnce(['e51']);
    earlier.messages = [text('e50', 'more'), text('e51', 'last'), messages[0]];
    const first = (await request('history', { cursor: prior.cursor })) as History;
    expect(before).toHaveBeenLastCalledWith(key, 'same', 'e52');
    expect(first.messages.map((m) => m.id)).toEqual(['gw:e50', 'gw:e51']);
  });

  it('carries a reset at the page edge without treating retained rows as an old interval', async () => {
    const { request, before, tail, rpc } = hostForTest();
    Object.assign(tail, { hasMore: true, nextOffset: 50 });
    const head = (await request('history')) as History;
    expect(head.cursor).toMatch(/^offset:/);
    Object.assign(tail, { hasMore: false, offset: 50, messages: [text('kept', 'last prior')] });
    const bottom = (await request('history', { cursor: head.cursor })) as History;
    expect(bottom.cursor).toMatch(/^archive:/);
    before.mockResolvedValueOnce(['kept', 'prior']);
    const previous = (await request('history', { cursor: bottom.cursor })) as History;
    expect(before).toHaveBeenCalledWith(key, 'same', 'cut');
    expect(rpc).toHaveBeenLastCalledWith(
      'openclaw',
      'chat.history',
      expect.objectContaining({ messageId: 'prior' }),
    );
    expect(previous.messages).toHaveLength(2);
    await expect(request('history', { key: 'another', cursor: head.cursor })).rejects.toThrow();
  });
  it.each([{ offset: 0 }, { windowReset: true }])(
    'rejects the replacement head even in the same transcript %o',
    async (patch) => {
      const { request, tail } = hostForTest();
      Object.assign(tail, { hasMore: true, nextOffset: 50 });
      const head = (await request('history')) as History;
      Object.assign(tail, { hasMore: false, ...patch });
      await expect(request('history', { cursor: head.cursor })).rejects.toMatchObject({
        code: 'history_changed',
      });
    },
  );
  it('bounds a scoped search and never accepts an arbitrary session or message anchor', async () => {
    const { request, guest, rpc } = hostForTest();
    await expect(request('findMessages', { query: 'Monday' }, guest.token)).rejects.toThrow();
    await expect(request('findMessages', { query: '   ' })).rejects.toThrow();
    await expect(request('findMessages', { query: 'a'.repeat(257) })).rejects.toThrow();
    const results = (await request('findMessages', { query: 'Monday' })) as HistoryMatches;
    expect(results.hits).toHaveLength(1);
    expect(results.incomplete).toBe(true);
    expect(JSON.stringify(results)).not.toContain('private');
    expect(rpc).toHaveBeenLastCalledWith('openclaw', 'sessions.search', {
      sessionKeys: [key],
      query: 'Monday',
      limit: 20,
    });
    const { ref } = results.hits[0];
    await expect(request('messageContext', { ref }, guest.token)).rejects.toThrow();
    await expect(request('messageContext', { ref: 'prior' })).rejects.toThrow();
    await expect(request('history', { cursor: ref })).rejects.toThrow();
    await expect(request('messageContext', { ref })).resolves.toMatchObject({
      focus: 'gw:prior',
      messages: [{ text: 'on Sunday' }, { text: 'on Monday' }],
    });
  });
});
it('locates only predecessor IDs on the active path of the matching local session, without a payload table', async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'ck-history-')));
  const dir = join(home, '.openclaw', 'agents', 'one', 'agent');
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  vi.stubEnv('OPENCLAW_STATE_DIR', join(home, '.openclaw'));
  try {
    mkdirSync(dir, { recursive: true });
    const db = new DatabaseSync(join(dir, 'openclaw-agent.sqlite'));
    try {
      db.exec(`CREATE TABLE session_nodes(session_key,current_session_id,archived_at);
       CREATE TABLE transcript_event_identities (session_id,seq,event_id,event_type);
       CREATE TABLE session_transcript_active_events (session_id,event_seq,active_position,message_position);
       INSERT INTO session_nodes VALUES ('agent:one:main','same',NULL);
       INSERT INTO transcript_event_identities VALUES ('same',1,'prior','message'),('same',2,'fork','message'),('same',3,'cut','reset'),('same',4,'new','message'),('other',1,'other','message');
       INSERT INTO session_transcript_active_events VALUES ('same',1,1,1),('same',3,2,NULL),('same',4,3,2);`);
    } finally {
      db.close();
    }
    expect(await previousIds(key, 'same', 'cut')).toEqual(['prior']);
    expect(await previousIds(key, 'same', 'prior')).toEqual([]);
    for (const [k, s, id] of [
      [key, 'other', 'cut'],
      [key, 'same', 'fork'],
      ['agent:one:other', 'same', 'cut'],
      ['agent:../one:main', 'same', 'cut'],
    ])
      expect(await previousIds(k, s, id)).toBeUndefined();
  } finally {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});
