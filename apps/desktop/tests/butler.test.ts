import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { butler, needsStatusPicker, statusChoices, statusLabels, statusLine, summaryOutsideList, type ButlerOptions } from '../src/butler';
import { Chat } from '../src/chat';
import { remoteRequestText } from '../src/inbox';
import { Reading } from '../src/reading';
import { identity, type Agent, type Device, type Host, type Thread, type Workspace } from '../src/model';

const thread = (key: string, extra: Partial<Thread> = {}, id = 'codex'): Thread => ({
  id,
  key,
  title: 'Chat ' + key,
  preview: '',
  updated: 10,
  active: false,
  mode: 'send',
  ...extra,
});
const agent = (id: string, backend: Agent['backend'], sessions: Thread[], extra: Partial<Agent> = {}): Agent => ({
  id,
  backend,
  label: id,
  installed: true,
  connected: true,
  sessions: sessions.map((t) => ({ ...t, id })),
  projects: [],
  create: true,
  images: false,
  ...extra,
});

describe('butler summary', () => {
  it('supplements only the exact visible thread until its list catches up', () => {
    const first = thread('same', { mode: 'watch' }, 'alpha');
    const other = thread('same', { mode: 'watch' }, 'beta');
    const a = agent(first.id, 'openclaw', [first]);
    const b = agent(other.id, 'openclaw', [other]);
    const opts = { liveScope: identity(first) };
    const active = butler([a, b], opts);
    expect(active).toMatchObject({ working: 1, mood: 'working', lead: opts.liveScope });
    expect(summaryOutsideList(active, [other])).toBe(true);
    expect(summaryOutsideList(active, [first])).toBe(false);
    expect(a.sessions[0].active).toBe(false);
    expect(butler([a, b]).working).toBe(0);
    expect(butler([agent(first.id, 'openclaw', [{ ...first, active: true }]), b], opts).working).toBe(1);
    expect(butler([b], opts).working).toBe(0);
    expect(butler([a, b], { ...opts, offline: true }).working).toBe(0);
    expect(butler([{ ...a, connected: false }, b], opts).working).toBe(0);
    expect(butler([agent(first.id, 'hermes', [{ ...first, nativeMain: true }])], opts).working).toBe(0);
    const hidden = agent(first.id, 'codex', [{ ...first, title: '[OpenClaw conversation] summary' }]);
    expect(butler([hidden], { ...opts, hideRuns: true }).working).toBe(0);
  });

  it('keeps requests and failures ahead of a fresh run in the same conversation', () => {
    const current = thread('same');
    const liveScope = identity(current);
    const waiting = agent(current.id, 'codex', [{ ...current, attention: 'approval' }]);
    const failed = agent(current.id, 'codex', [{ ...current, attention: 'error' }]);
    expect(butler([waiting], { liveScope, local: true })).toMatchObject({ waiting: 1, working: 0 });
    expect(butler([waiting], { liveScope })).toMatchObject({ elsewhere: 1, working: 0 });
    expect(butler([failed], { liveScope })).toMatchObject({ trouble: 1, working: 0 });
  });

  it('compares only visible summary categories and only within this grant', () => {
    const waiting = thread('question', { attention: 'input' });
    const failed = thread('failed', { attention: 'error' });
    const busy = thread('busy', { active: true });
    const idle = thread('idle');
    const host = agent('codex', 'codex', [waiting, failed, busy, idle]);
    const mixed = butler([host], { local: true });
    expect(mixed.sentence).toBe('1 个在等你 · 1 个出了问题');
    expect(summaryOutsideList(mixed, [waiting, failed])).toBe(false);
    expect(summaryOutsideList(mixed, [waiting, busy, idle])).toBe(true);
    const guest = butler([{ ...host, sessions: [busy, idle] }]);
    expect(summaryOutsideList(guest, [busy])).toBe(false);
    expect(summaryOutsideList(guest, [idle])).toBe(true);
    expect(summaryOutsideList(guest, [{ ...busy, id: 'other' }])).toBe(true);
    expect(summaryOutsideList(butler([host], { offline: true }), [])).toBe(false);
  });

  it('holds only a passive caption during a short catalog gap and never extends its deadline', () => {
    const busy = butler([agent('codex', 'codex', [thread('a', { active: true })])]);
    const lost = agent('codex', 'codex', [], { connected: false, reconnecting: true });
    const absent = butler([lost]);
    const working = statusLine(busy, undefined, 1);
    const held = statusLine(absent, working, 100);
    expect(held).toEqual({ mood: 'working', sentence: '1 个在干活', until: 15100 });
    expect(statusLine(absent, held, 12000)).toEqual(held);
    expect(statusLine(absent, held, 15100)).toEqual({ mood: 'away', sentence: 'Agent 暂时没回应' });
    expect(statusLine(butler([lost], { offline: true }), held, 200)).toEqual({
      mood: 'away', sentence: '暂时连不上',
    });

    // A different Agent can need the viewer while the first is reconnecting.
    const ask = agent('pi', 'pi', [thread('b', { attention: 'approval' })]);
    for (const local of [true, false]) {
      const request = statusLine(butler([lost, ask], { local }), held, 200);
      expect(request.sentence).toBe(local ? '1 个在等你' : '1 个要回原电脑处理');
      expect(statusLine(absent, request, 201).mood).toBe('away');
    }
    const failed = agent('pi', 'pi', [thread('f', { attention: 'error' })]);
    const problem = statusLine(butler([lost, failed]), held, 250);
    expect(problem.sentence).toBe('1 个出了问题');
    expect(statusLine(absent, problem, 251).mood).toBe('away');
  });

  it('leads with what waits for the owner and joins at most two facts', () => {
    const state = butler(
      [
        agent('codex', 'codex', [
          thread('ask', { attention: 'input', active: true, updated: 30 }),
          thread('approve', { attention: 'approval', active: true, updated: 20 }),
          thread('run', { active: true }),
          thread('idle'),
        ]),
        agent('pi', 'pi', [thread('broken', { attention: 'error' }), thread('busy', { active: true })]),
      ],
      { local: true },
    );
    expect(state).toMatchObject({ mood: 'needs_you', waiting: 2, trouble: 1, working: 2, elsewhere: 0 });
    expect(state.sentence).toBe('2 个在等你 · 1 个出了问题');
    // Approvals block a run and come first, then questions, then failures.
    expect(state.items.map((item) => [item.key, item.need])).toEqual([
      ['approve', 'approval'],
      ['ask', 'input'],
      ['broken', 'trouble'],
    ]);
    expect(state.items[0]).toMatchObject({
      scope: identity({ id: 'codex', key: 'approve' }),
      id: 'codex',
      label: 'Codex · Chat approve · 等你确认',
    });
    expect(state.lead).toBe(state.items[0].scope);
    expect(state.rows).toHaveLength(6);
    expect(state.connections).toEqual(['codex', 'pi']);
  });

  it('follows the priority of moods down to a quiet or absent roster', () => {
    const one = (t: Thread[], options: ButlerOptions = { local: true }) =>
      butler([agent('codex', 'codex', t)], options);
    expect(one([thread('a', { attention: 'cron_failed' }), thread('b', { active: true })])).toMatchObject({
      mood: 'trouble',
      sentence: '1 个出了问题 · 1 个在干活',
    });
    const working = one([thread('a', { active: true, updated: 5 }), thread('b', { active: true, updated: 9 })]);
    expect(working).toMatchObject({ mood: 'working', sentence: '2 个在干活', items: [] });
    // With nothing urgent the cat leads to the run that moved last.
    expect(working.lead).toBe(identity({ id: 'codex', key: 'b' }));
    expect(one([thread('a')])).toMatchObject({ mood: 'quiet', sentence: '都歇着呢', lead: undefined });
    expect(butler([], { local: true })).toMatchObject({ mood: 'away', sentence: '电脑上还没有 Agent' });
    expect(butler([agent('codex', 'codex', [], { connected: false })], { local: true })).toMatchObject({
      mood: 'away',
      sentence: 'Agent 都不在线',
    });
    const slow = butler([agent('codex', 'codex', [], { connected: false, issue: 'timeout' })], { local: true });
    expect(slow).toMatchObject({ mood: 'away', sentence: 'Agent 暂时没回应', unsettled: true });
    expect(one([thread('a', { attention: 'input' })], { local: true, offline: true })).toMatchObject({
      mood: 'away',
      sentence: '暂时连不上',
      waiting: 0,
      rows: [],
    });
  });

  it('bounds the list, keeps pinned rows first and shortens long titles to one line', () => {
    const rows = Array.from({ length: 8 }, (_, i) =>
      thread('q' + i, { attention: 'input', updated: i, pinned: i === 0 }),
    );
    rows.push(thread('long', { attention: 'approval', title: 'x'.repeat(90) + '\n second line' }));
    const state = butler([agent('codex', 'codex', rows)], { local: true });
    expect(state.waiting).toBe(9);
    expect(state.items).toHaveLength(5);
    expect(state.items.map((item) => item.key)).toEqual(['long', 'q0', 'q7', 'q6', 'q5']);
    expect(state.items[0].label).toBe('Codex · ' + 'x'.repeat(39) + '… · 等你确认');
    expect(state.sentence).toBe('9 个在等你');
  });

  it('counts what a guest or another computer shows without calling it answerable', () => {
    const waiting = thread('ask', { attention: 'approval', active: true });
    const guest = butler([agent('codex', 'codex', [waiting, thread('run', { active: true })])], { local: false });
    expect(guest).toMatchObject({ mood: 'needs_you', waiting: 0, elsewhere: 1, working: 1 });
    expect(guest.sentence).toBe('1 个要回原电脑处理 · 1 个在干活');
    expect(guest.items[0]).toMatchObject({ need: 'elsewhere', label: 'Codex · Chat ask · 回原电脑处理' });
    const peer = agent('peer-1', 'codex', [waiting], { machine: 'Studio' });
    const owner = butler([agent('codex', 'codex', [thread('idle')]), peer], { local: true });
    expect(owner).toMatchObject({ waiting: 0, elsewhere: 1, sentence: '1 个要回原电脑处理' });
    expect(owner.rows.find((row) => row.connection === 'peer-1')).toMatchObject({
      remote: true,
      agent: 'Codex · Studio',
    });
    expect(butler([], { local: false }).sentence).toBe('Agent 都不在线');
  });

  it('names only the granted request type and original computer, with a neutral fallback', () => {
    expect(remoteRequestText('approval', '工作室的电脑')).toEqual({
      label: '回原电脑确认', note: '请在「工作室的电脑」上确认是否允许。',
    });
    expect(remoteRequestText('input', 'Studio')).toEqual({
      label: '回原电脑回答', note: '请在「Studio」上回答问题。',
    });
    expect(remoteRequestText(undefined, '原电脑')).toEqual({
      label: '回原电脑处理', note: '请在原电脑上处理请求。',
    });
    expect(remoteRequestText(null, 'Studio').note).toBe('请在「Studio」上处理请求。');
    const hidden = agent('codex', 'codex', [thread('unshared')]);
    expect(statusChoices(butler([hidden]), hidden.sessions)).toEqual([]);
  });

  it('offers every granted issue, even past the tray limit, without exposing request contents', () => {
    const live = agent('codex', 'codex', [
      thread('ask', { title: 'Friday', attention: 'input' }),
      thread('approve', { title: 'Friday', attention: 'approval' }),
      ...Array.from({ length: 6 }, (_, i) => thread('failed' + i, { title: 'Friday', attention: 'error' })),
      thread('hidden', { title: '[OpenClaw conversation] nightly', attention: 'cron_failed' }),
      thread('busy', { active: true }),
    ]);
    const cached = agent('offline', 'pi', [thread('old', { attention: 'error' })], { connected: false });
    const guest = butler([live, cached], { hideRuns: true });
    const inbox = [...live.sessions, ...cached.sessions].reverse();
    expect(guest.items).toHaveLength(5);
    expect(needsStatusPicker(guest)).toBe(true);
    const choices = statusChoices(guest, inbox);
    expect(choices.map((c) => c.label)).toEqual([...Array(6).fill('出了问题'), '回原电脑确认', '回原电脑回答']);
    expect(choices[0].thread).toBe(live.sessions[7]);
    expect(choices.at(-1)?.thread).toBe(live.sessions[0]);
    expect(statusChoices(guest, [])).toEqual([]);
    const restricted = { ...live, sessions: live.sessions.slice(1, 2) };
    expect(statusChoices(butler([restricted]), inbox)).toEqual([
      { thread: live.sessions[1], label: '回原电脑确认' },
    ]);
    expect(statusChoices(butler([live], { offline: true }), inbox)).toEqual([]);
    const owner = butler([live], { local: true, hideRuns: true });
    expect(statusChoices(owner, inbox).map((c) => c.label)).toEqual(['等你确认', '等你回答']);
    expect([...statusLabels(owner).values()]).toEqual(['等你回答', '等你确认', ...Array(6).fill('出了问题')]);
    expect([...statusLabels(guest).values()]).toEqual(['回原电脑回答', '回原电脑确认', ...Array(6).fill('出了问题')]);
    expect(statusLabels(butler([live], { local: true, offline: true })).size).toBe(0);
  });

  it('gives the sole actionable request priority before offering a failure and another computer', () => {
    const peer = agent('peer', 'codex', [thread('q', { attention: 'input' })], { machine: 'Studio' });
    const failed = agent('local', 'pi', [thread('q', { attention: 'cron_failed' })]);
    const waiting = agent('owner', 'codex', [thread('q', { attention: 'approval' })]);
    const inbox = [peer, failed, waiting].flatMap((a) => a.sessions);
    const before = butler([peer, failed, waiting], { local: true });
    expect(needsStatusPicker(before)).toBe(false);
    expect(before.lead).toBe(identity(waiting.sessions[0]));
    expect(statusChoices(before, inbox)).toEqual([{ thread: waiting.sessions[0], label: '等你确认' }]);
    const after = butler([peer, failed], { local: true });
    expect(needsStatusPicker(after)).toBe(true);
    expect(statusChoices(after, inbox)).toEqual([
      { thread: peer.sessions[0], label: '回原电脑回答' },
      { thread: failed.sessions[0], label: '出了问题' },
    ]);
    const one = butler([peer], { local: true });
    expect(needsStatusPicker(one)).toBe(false);
    expect(one.lead).toBe(identity(peer.sessions[0]));
    expect(needsStatusPicker(butler([failed], { local: true }))).toBe(false);
    expect(needsStatusPicker(butler([]))).toBe(false);
  });

  it('applies the inbox rule for hidden OpenClaw run records', () => {
    const mirror = thread('m', { title: '[OpenClaw conversation] nightly', attention: 'approval' });
    const agents = [agent('codex', 'codex', [mirror])];
    expect(butler(agents, { local: true, hideRuns: true })).toMatchObject({ waiting: 0, mood: 'quiet' });
    const shown = butler(agents, { local: true });
    expect(shown.waiting).toBe(1);
    expect(shown.items[0].label).toBe('Codex · OpenClaw 运行记录 · 等你确认');
  });

  it('changes its signature only when something visible changes', () => {
    const before = butler([agent('codex', 'codex', [thread('a', { active: true, updated: 1 })])], { local: true });
    const later = butler([agent('codex', 'codex', [thread('a', { active: true, updated: 1, preview: 'new' })])], {
      local: true,
    });
    expect(later.signature).toBe(before.signature);
    const asked = butler([agent('codex', 'codex', [thread('a', { attention: 'input' })])], { local: true });
    expect(asked.signature).not.toBe(before.signature);
  });

  it('treats empty and malformed input as an absent roster instead of throwing', () => {
    for (const input of [undefined, null, 'agents', 7, {}, [null, 3, 'x', { id: 'codex' }]])
      expect(butler(input, { local: true })).toMatchObject({ mood: 'away', rows: [], items: [], waiting: 0 });
    const broken = {
      ...agent('codex', 'codex', []),
      sessions: [
        null,
        'row',
        { id: 'codex' },
        { id: 'codex', key: '' },
        { id: 7, key: 'a' },
        { id: 'codex', key: 'ok', title: 9, updated: 'soon', attention: 'surprise', active: 'yes' },
        { id: 'codex', key: 'ask', title: 'Ask', updated: NaN, attention: 'input' },
      ],
    };
    const state = butler([broken, { ...broken, backend: 'unknown' }, { ...broken, sessions: 'none' }], {
      local: true,
    });
    expect(state.rows.map((row) => [row.address, row.state, row.title])).toEqual([
      [JSON.stringify(['codex', 'ok']), 'idle', 'Codex'],
      [JSON.stringify(['codex', 'ask']), 'waiting', 'Ask'],
    ]);
    expect(state).toMatchObject({ mood: 'needs_you', sentence: '1 个在等你', working: 0 });
  });
});

describe('butler feed from the owner workspace', () => {
  function fixture() {
    const dir = mkdtempSync(join(tmpdir(), 'clawket-butler-'));
    const device: Device = { id: 'pi', backend: 'pi', label: 'pi', installed: true, connected: true };
    const sessions = [
      { key: 'a', title: 'A', updatedAt: 5, hasActiveRun: true, attention: 'approval' },
      { key: 'b', title: 'B', updatedAt: 4, hasActiveRun: false },
    ];
    const host: Host = {
      inventory: async () => [device],
      start: async () => device,
      invite: async () => ({ qr: '' }),
      close: async () => {},
      call: async (_id, method) => {
        if (method === 'health') return { status: 'ok' };
        if (method === 'sessions.list') return sessions;
        return [];
      },
    };
    const feed = vi.fn();
    const reading = new Reading(join(dir, 'bookmarks.json'));
    const chat = new Chat(host, { reading, butler: feed, pickDirectory: async () => undefined, openBrowser() {} });
    const owner = (op: string, extra = {}) => chat.handle(chat.access.owner, { op, ...extra }, '');
    return { chat, feed, owner, reading, dir, done: () => rmSync(dir, { recursive: true, force: true }) };
  }

  it('feeds the owner view only, and asks only the owner window to open a conversation', async () => {
    const { chat, feed, owner, done } = fixture();
    try {
      const first = (await owner('workspace')) as Workspace;
      expect(feed).toHaveBeenCalledTimes(1);
      expect(butler(feed.mock.calls[0][0], { local: true })).toMatchObject({ waiting: 1, sentence: '1 个在等你' });
      expect(first).toMatchObject({ notify: true });
      expect(first.open).toBeUndefined();

      const scope = identity({ id: 'pi', key: 'a' });
      const version = chat.version;
      chat.focus(scope);
      expect(chat.version).toBeGreaterThan(version);
      expect(((await owner('workspace')) as Workspace).open).toEqual({ scope, n: 1 });

      const grant = chat.access.request();
      chat.access.allow(grant.id, identity({ id: 'pi', key: 'b' }), false);
      feed.mockClear();
      const guest = (await chat.handle(grant.token, { op: 'workspace' }, '')) as Workspace;
      expect(feed).not.toHaveBeenCalled();
      expect(guest.open).toBeUndefined();
      expect(guest.notify).toBeUndefined();
      // The guest sees one granted, idle conversation and nothing of the approval elsewhere.
      expect(butler(guest.agents, { local: false })).toMatchObject({
        sentence: '都歇着呢',
        waiting: 0,
        elsewhere: 0,
        working: 0,
        rows: [{ address: JSON.stringify(['pi', 'b']) }],
      });
      await expect(chat.handle(grant.token, { op: 'notify', enabled: false }, '')).rejects.toThrow();

      vi.useFakeTimers({ now: Date.now() + 16000 });
      expect(((await owner('workspace')) as Workspace).open).toBeUndefined();
    } finally {
      vi.useRealTimers();
      done();
    }
  });

  it('keeps the notification preference with the other local preferences, on by default', async () => {
    const { owner, reading, dir, done } = fixture();
    try {
      expect(reading.notify).toBe(true);
      await expect(owner('notify', { enabled: 'no' })).rejects.toThrow();
      expect(reading.notify).toBe(true);
      await owner('notify', { enabled: false });
      expect(((await owner('workspace')) as Workspace).notify).toBe(false);
      expect(new Reading(join(dir, 'bookmarks.json')).notify).toBe(false);
      await owner('notify', { enabled: true });
      expect(new Reading(join(dir, 'bookmarks.json')).notify).toBe(true);
    } finally {
      done();
    }
  });

  it('reads for the tray without recording a reading baseline', async () => {
    const { chat, feed, owner, done } = fixture();
    try {
      await chat.survey();
      expect(feed).toHaveBeenCalledTimes(1);
      expect(butler(feed.mock.calls[0][0], { local: true }).waiting).toBe(1);
      // The window has not shown these conversations yet: no marks, so they can still appear unread.
      const first = (await owner('workspace')) as Workspace;
      expect(first.agents[0].sessions.map((t) => t.previous)).toEqual([undefined, undefined]);
      const second = (await owner('workspace')) as Workspace;
      expect(second.agents[0].sessions.map((t) => t.previous)).toEqual([5, 4]);
    } finally {
      done();
    }
  });
});

describe('tray artwork', () => {
  const size = (file: string) => {
    const data = readFileSync(new URL('../assets/tray/' + file, import.meta.url));
    expect(data.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    expect(data.subarray(12, 16).toString('latin1')).toBe('IHDR');
    return [data.readUInt32BE(16), data.readUInt32BE(20)];
  };
  it('ships every mood for the macOS menu bar and for Windows and Linux trays', () => {
    const files = readdirSync(new URL('../assets/tray/', import.meta.url)).sort();
    const expected = ['calm', 'alert', 'away'].flatMap((name) => [
      name + '.png',
      name + 'Template.png',
      name + 'Template@2x.png',
    ]);
    expect(files).toEqual(expected.sort());
    for (const name of ['calm', 'alert', 'away']) {
      expect(size(name + 'Template.png')).toEqual([18, 18]);
      expect(size(name + 'Template@2x.png')).toEqual([36, 36]);
      expect(size(name + '.png')).toEqual([32, 32]);
    }
  });
});
