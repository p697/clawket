import { describe, it, expect, vi } from 'vitest';
import { SingleReader, retainLocalRows } from '../src/continuity';
import { pendingTimeline, historyOverlap, sameTranscript } from '../src/transcript';
import { history } from '../src/conversations';
import { Drafts, changedSource, draftLines, scopedDraft } from '../src/outbox';
import {
  agentChoices,
  canRespond,
  faceKey,
  faceLabel,
  faceName,
  inboxLabels,
  inboxPreview,
  isMirror,
  listOrder,
  matchesAgent,
  matchingLine,
  previewText,
} from '../src/inbox';
import { Chat } from '../src/chat';
import { Denied } from '../src/access';
import { identity, type Workspace, type Agent, type Host, type Thread } from '../src/model';

const draftPreview = (draft: Parameters<typeof draftLines>[0]) => draftLines(draft)[0];
const matchesPreview = (preview: ReturnType<typeof inboxPreview>, query: string) => !!matchingLine(preview, query);

const thread: Thread = {
  id: 'openclaw',
  key: 'agent:one:main',
  mode: 'send',
  direct: 'main',
  active: false,
  title: 'OpenClaw',
  updated: 12,
  preview: 'hello',
};
const local: Agent = {
  backend: 'openclaw',
  id: 'openclaw',
  connected: true,
  label: 'OpenClaw',
  create: true,
  images: true,
  sessions: [thread],
  installed: true,
  projects: [],
};
const host = (agents: Agent[], local = true): Workspace => ({
  agents,
  machine: 'here',
  local,
  write: true,
  version: 1,
  grants: [],
});

it('distinguishes repeated chat titles by recipient in the authorized list only', () => {
  const writer: Agent = { ...local, backend: 'claude-code', id: 'writer' };
  const planner: Agent = { ...local, backend: 'codex', id: 'planner' };
  const a = { ...thread, id: writer.id, title: '本周安排' };
  const b = { ...a, id: planner.id };
  const c = { ...a, title: '其他任务', key: 'other' };
  const agents = [writer, planner];
  expect(inboxLabels([a, c], agents, 'Home').size).toBe(0);
  const hints = inboxLabels([a, b, c], agents, 'Home');
  expect(hints.get(a)).toEqual({ text: 'Claude Code' });
  expect(hints.get(b)).toEqual({ text: 'Codex' });
  expect(hints.has(c)).toBe(false);
  const d = { ...a, key: 'another' };
  expect(inboxLabels([a, d], agents, 'Home').get(a)?.ordinal)
    .toEqual(inboxLabels([d, a], agents, 'Home').get(a)?.ordinal);
});

it('fits the brand under a single avatar without shortening its accessible name', () => {
  const writer: Agent = { ...local, backend: 'claude-code', id: 'writer' };
  const coder: Agent = { ...local, backend: 'deepseek-harness', id: 'coder' };
  const agents = [local, writer, coder];
  expect(faceName(writer, agents, 'Home')).toEqual({ label: 'Claude Code', short: 'Claude' });
  expect(faceName(coder, agents, 'Home')).toEqual({ label: 'DeepSeek Harness', short: 'DeepSeek' });
  expect(faceName(local, agents, 'Home')).toEqual({ label: 'OpenClaw', short: 'OpenClaw' });
});

it('keeps a product filter separate from two faces on different computers', () => {
  const peer: Agent = { ...local, id: 'remote', machine: 'Studio' };
  const other: Agent = { ...local, id: 'pi', backend: 'pi' };
  const agents = [local, peer, other];
  const matching = (filter: string) => agents.filter((a) => matchesAgent(a, filter));
  expect(matching('')).toEqual(agents);
  expect(matching('openclaw')).toEqual([local, peer]);
  expect(matching(faceKey(peer))).toEqual([peer]);
  expect(matching(faceKey(local))).toEqual([local]);
  expect(matching('@missing')).toEqual([]);
  expect(faceLabel(peer, agents, 'Home')).toBe('OpenClaw · Studio');
  expect(faceLabel(local, agents, 'Home')).toBe('OpenClaw · Home');
  expect(faceLabel(other, agents, 'Home')).toBe('Pi');
  expect(agentChoices([peer], faceKey(peer), 'Home')).toEqual([{ value: faceKey(peer), label: 'OpenClaw' }]);
  expect(agentChoices([local, peer], faceKey(peer), 'Home')).toEqual([
    { value: 'openclaw', label: '全部 OpenClaw' },
    { value: faceKey(local), label: 'OpenClaw · Home' },
    { value: faceKey(peer), label: 'OpenClaw · Studio' },
  ]);
  expect(agentChoices([local], faceKey(peer), 'Home').at(-1)).toEqual({
    value: faceKey(peer),
    label: '已断开的 Agent',
  });
});

it('labels project-scoped connections on the same machine without their paths or connection IDs', () => {
  const a: Agent = { ...local, backend: 'pi', id: 'pi:opaque-a', project: '/private/a/海报' };
  const b = { ...a, id: 'pi:opaque-b', project: '日历' };
  const c = { ...a, id: 'pi:opaque-c', project: 'C:\\private\\海报' };
  expect(faceLabel(a, [a, b], 'Home')).toBe('Pi · 海报');
  expect(agentChoices([a, b, c], faceKey(c), 'Home').map((item) => item.label))
    .toEqual(['全部 Pi', 'Pi · 海报 1', 'Pi · 日历', 'Pi · 海报 2']);
  expect([a, b, c].filter((peer) => matchesAgent(peer, faceKey(c)))).toEqual([c]);
  const remote = { ...b, id: 'other', machine: 'Studio' };
  const result = { label: 'Pi · 海报 2 · Home', short: '海报', ordinal: 2, host: 'Home' };
  expect(faceName(c, [a, b, c, remote], 'Home')).toEqual(result);
  expect(faceName(c, [remote, c, a, b], 'Home')).toEqual(result);
  const d = { ...remote, id: 'pi:opaque-d', project: '/another/path/海报' };
  expect(faceName(d, [a, b, remote, d], 'Home')).toEqual({
    label: 'Pi · 海报 2 · Studio', short: '海报', ordinal: 2, host: 'Studio',
  });
});

it('distinguishes unsent work across one visit from accepted or queued messages', () => {
  const drafts = new Drafts();
  drafts.set('first', { text: '   ' });
  expect(drafts.exitRisk()).toBeUndefined();
  drafts.set('first', { text: '', quote: { text: 'quoted text' } });
  expect(drafts.exitRisk()).toBe('draft');
  const turn = drafts.begin('first', false)!;
  expect(drafts.exitRisk()).toBe('pending');
  drafts.settle('first', turn.nonce, 'unknown');
  expect(drafts.exitRisk()).toBe('pending');
  drafts.set('other', { text: '', image: { type: 'image', name: 'sample.png', mimeType: 'image/png', content: 'aA==' } });
  expect(drafts.exitRisk()).toBe('both');
  drafts.settle('first', turn.nonce, 'accepted');
  expect(drafts.exitRisk()).toBe('draft');
  drafts.set('other', { text: 'queue this' });
  drafts.settle('other', drafts.begin('other', true)!.nonce, 'queued');
  expect(drafts.exitRisk()).toBeUndefined();
});

it('keeps a rejected message at risk when the next draft is cleared', () => {
  const drafts = new Drafts();
  drafts.set('a', { text: 'first' });
  const turn = drafts.begin('a', false)!;
  drafts.set('a', { ...drafts.get('a')!, text: 'second' });
  drafts.settle('a', turn.nonce, 'rejected');
  drafts.set('a', { ...drafts.get('a')!, text: '' });
  expect(drafts.exitRisk()).toBe('draft');
  drafts.dismiss('a', turn.nonce);
  expect(drafts.exitRisk()).toBeUndefined();
});

it('keeps the exit warning for a replaced chat until both the old request and the new draft are handled', () => {
  const drafts = new Drafts();
  drafts.set('a', { text: 'sent to the original chat' });
  const turn = drafts.begin('a', false, undefined, 'original', 1)!;
  drafts.set('a', { ...drafts.get('a')!, text: 'still editing' });
  drafts.settle('a', turn.nonce, 'unknown');
  drafts.set('a', scopedDraft(drafts.get('a')!, 'send', 1, 'replacement'));
  drafts.resolveSource('a', drafts.get('a')!, 1, 'replacement', 'clear');
  expect(drafts.exitRisk()).toBe('both');
  drafts.dismiss('a', turn.nonce);
  expect(drafts.exitRisk()).toBe('draft');
  drafts.resolveSource('a', drafts.get('a')!, 1, 'replacement', 'clear');
  expect(drafts.exitRisk()).toBeUndefined();
});

it('matches an unconfirmed submission and the next draft without treating the draft as its receipt', () => {
  const data = new Drafts();
  data.set('a', { text: 'submit me' });
  const sent = data.begin('a', false)!;
  data.settle('a', sent.nonce, 'unknown');
  data.set('a', { ...data.get('a')!, text: '  Next\nidea  ' });
  const line = inboxPreview(thread, local, data.get('a'));
  expect(line.drafts[0]).toEqual({ label: '发送待确认', text: 'submit me' });
  expect(matchingLine(line, 'next idea')?.label).toBe('草稿');
  expect(matchingLine(line, 'submit')?.label).toBe('发送待确认');
  for (const query of ['submit', '发送待确认', '草稿', 'next idea', 'hello'])
    expect(matchesPreview(line, query)).toBe(true);
  expect(matchesPreview(line, sent.nonce)).toBe(false);
  expect(matchesPreview(inboxPreview(thread, local), 'next idea')).toBe(false);
});

it('shows a queued message only for its current queue and gives a later draft precedence', () => {
  const t = { ...thread, mode: 'queue' as const };
  const agent = { ...local, backend: 'codex' as const, epoch: 7 };
  const data = new Drafts();
  data.set('a', { text: 'check status', epoch: 7 });
  data.settle('a', data.begin('a', true)!.nonce, 'queued');
  const d = data.get('a')!;
  expect(inboxPreview(t, agent, d).drafts[0]).toEqual({ label: '已入队', text: 'check status' });
  expect(inboxPreview(t, local, { ...d, epoch: 0 }).drafts[0]?.label).toBe('已入队');
  const line = inboxPreview(t, agent, { ...d, text: 'draft' });
  expect(line.drafts[0]).toEqual({ label: '草稿', text: 'draft' });
  expect(matchesPreview(line, 'check status')).toBe(true);
  expect(matchingLine(line, '已入队')).toEqual({ label: '已入队', text: 'check status' });
  expect(matchesPreview(inboxPreview(t, { ...agent, epoch: 8 }, d), 'check status')).toBe(false);
  expect(inboxPreview(thread, agent, d).drafts[0]).toBeUndefined();
  expect(inboxPreview(thread, agent, { text: '  ' }).drafts[0]).toBeUndefined();
});

it('finds a note after a long queue quote only during the original receipt and replaces it on the next submit', () => {
  const t = { ...thread, mode: 'queue' as const };
  const agent = { ...local, backend: 'codex' as const, epoch: 7 };
  const drafts = new Drafts();
  const quote = { text: '核对展位指南。'.repeat(50) };
  const text = 'Check BILINGUAL-218 before opening.';
  drafts.set('a', { text, quote, epoch: 7 });
  const first = drafts.begin('a', true, undefined, 'market')!;
  drafts.set('a', { ...drafts.get('a')!, text: '明早再看一次' });
  drafts.settle('a', first.nonce, 'queued');
  const item = drafts.get('a')!;
  expect(first.text.indexOf('BILINGUAL-218')).toBeGreaterThan(180);
  expect(matchingLine(inboxPreview(t, agent, item), 'bilingual-218')).toEqual({
    label: '已入队', text: '> ' + quote.text + '\n\n' + text,
  });
  expect(matchingLine(inboxPreview(t, agent, item), '明早')?.label).toBe('草稿');
  expect(matchesPreview(inboxPreview(t, { ...agent, epoch: 8 }, item), 'bilingual-218')).toBe(false);
  expect(scopedDraft(item, 'queue', 7, 'other').queuedText).toBeUndefined();
  const next = drafts.begin('a', true, undefined, 'market')!;
  expect(next.text).toBe('明早再看一次');
  drafts.settle('a', next.nonce, 'queued');
  drafts.settle('a', first.nonce, 'queued');
  expect(draftLines(drafts.get('a'))).toEqual([{ label: '已入队', text: next.text }]);
  expect(drafts.get('a')?.previous).toBeUndefined();
});

it('retires an old queue receipt before the next edit can give it a different source', () => {
  const original = {
    text: '', source: 'source-one', epoch: 1, receipt: 'queued' as const,
    queue: true, queuedText: 'old admission', nonce: 'before',
  };
  expect(scopedDraft(original, 'queue', 1, 'source-one')).toBe(original);
  for (const item of [
    scopedDraft(original, 'queue', 2, 'source-one'),
    scopedDraft(original, 'queue', 1, 'source-two'),
    scopedDraft(original, 'send', 1),
    scopedDraft(original, 'watch', 1),
  ]) {
    expect(item.receipt).toBeUndefined();
    expect(item.queuedText).toBeUndefined();
    expect(item.nonce).toBeUndefined();
    expect(draftLines({ ...item, text: 'next', epoch: 2 })).toEqual([{ label: '草稿', text: 'next' }]);
  }
  expect(scopedDraft({ ...original, text: 'keep' }, 'queue', 2)).toMatchObject({
    text: 'keep', source: 'source-one', epoch: 1,
  });
  const unknown = { ...original, receipt: 'unknown' as const };
  expect(scopedDraft(unknown, 'send', 2)).toBe(unknown);
});

it('uses the visible reply and falls back to the sanitized catalog for older or busy conversations', () => {
  const t = { ...thread, preview: '::ui{hidden}\n## 计划\n- **清单** [详情](https://private.test)' };
  const last = { time: t.updated, text: '最新回复' };
  expect(inboxPreview(t, local, undefined, last).message).toBe('最新回复');
  for (const row of [{ ...t, updated: t.updated + 1 }, { ...t, active: true }, { ...t, attention: 'input' as const }]) {
    const line = inboxPreview(row, local, undefined, last);
    expect(line.message).toBe('计划 清单 详情');
    for (const term of ['hidden', 'private', '最新回复', '**']) expect(matchesPreview(line, term)).toBe(false);
  }
});

it('only reminds the owner about connected, local questions and approvals regardless of read time', () => {
  const question = { ...thread, attention: 'input' as const, previous: thread.updated };
  expect(canRespond(question, local, true)).toBe(true);
  expect(canRespond({ ...thread, attention: 'approval' }, local, true)).toBe(true);
  expect(canRespond({ ...thread, previous: 0, active: true }, local, true)).toBe(false);
  expect(canRespond(question, local, false)).toBe(false);
  expect(canRespond(question, { ...local, machine: 'Other' }, true)).toBe(false);
  expect(canRespond(question, { ...local, connected: false }, true)).toBe(false);
});

describe('retaining the local reading surface', () => {
  it.each(['timeout', 'disconnected', 'unavailable', 'main_unavailable'])(
    'retains local rows for %s without enabling actions',
    (issue) => {
      const partial = { ...local, connected: issue === 'main_unavailable', issue, sessions: [] };
      const page = retainLocalRows(host([local]), host([partial]));
      expect(page.agents[0]).toMatchObject({
        connected: false,
        create: false,
        images: false,
        reconnecting: true,
        sessions: [thread],
      });
      const dropped = retainLocalRows(page, host([]));
      expect(dropped.agents[0].sessions).toHaveLength(1);
      expect(retainLocalRows(dropped, host([local]))).toEqual(host([local]));
      expect(retainLocalRows(undefined, host([partial]))).toEqual(host([partial]));
    },
  );
  it('does not inherit temporary users, peer authority, replaced backends or deleted sessions', () => {
    const guest = host([local], false);
    const none = host([]);
    expect(retainLocalRows(guest, none)).toEqual(none);
    expect(retainLocalRows(host([local]), host([], false))).toEqual(host([], false));
    expect(retainLocalRows(host([{ ...local, machine: 'other' }]), none)).toEqual(none);
    for (const a of [
      { ...local, backend: 'hermes' as const, connected: false, sessions: [] },
      { ...local, sessions: [] },
    ]) {
      expect(retainLocalRows(host([local]), host([a]))).toEqual(host([a]));
    }
  });
  it('finishes a slow read despite bursts and discards all but the latest trailing request', async () => {
    const r = new SingleReader();
    const order: number[] = [];
    let finish!: () => void;
    const wait = new Promise<void>((done) => {
      finish = done;
    });
    r.request(async () => {
      order.push(1);
      await wait;
      order.push(2);
    });
    for (let i = 3; i < 31; i++)
      r.request(async () => {
        order.push(i);
      });
    expect(order).toEqual([1]);
    finish();
    await wait;
    await Promise.resolve();
    expect(order).toEqual([1, 2, 30]);
    r.close();
    r.request(async () => {
      order.push(31);
    });
    expect(order).toEqual([1, 2, 30]);
  });
  it('never publishes a stale inventory over a newer active catalog', async () => {
    const inventory = vi.fn(async () => [local]);
    const service = {
      inventory,
      call: async (_: string, m: string) =>
        m === 'agents.list' ? { defaultId: 'one' } : m === 'sessions.list' ? [thread] : {},
    } as unknown as Host;
    const chat = new Chat(service, { openBrowser() {}, pickDirectory: async () => undefined });
    const page = chat.handle(chat.access.owner, { op: 'workspace' }, '');
    chat.invalidate();
    expect(await page).toMatchObject({
      version: 1,
      agents: [{ connected: true, sessions: [{ direct: 'main' }] }],
    });
    expect(inventory).toHaveBeenCalledTimes(2);
  });
  it('releases only the grants bound to a lost socket, including additional conversations', () => {
    const chat = new Chat({} as Host, { openBrowser() {}, pickDirectory: async () => undefined });
    const grant = (...ids: string[]) => {
      const g = chat.access.request();
      const [first, ...rest] = ids.map((id) => identity({ id, key: 'main' }));
      chat.access.allow(g.id, first, false, Date.now(), rest);
      return g.token;
    };
    const solo = grant('openclaw');
    const group = grant('hermes', 'openclaw');
    const unaffected = grant('openclaw:other', 'codex');
    chat.invalidate();
    expect(chat.access.list()).toHaveLength(3);
    chat.disconnected('openclaw');
    for (const token of [solo, group]) expect(() => chat.access.get(token)).toThrow(Denied);
    expect(chat.access.get(unaffected).thread).toBeDefined();
    chat.disconnected();
    expect(chat.access.list()).toHaveLength(0);
  });
  it('routes a live chat while an unrelated inventory check is still waiting, and rejects a stale local turn after replacement', async () => {
    let finish!: (agents: Agent[]) => void;
    const pending = new Promise<Agent[]>((ok) => {
      finish = ok;
    });
    const call = vi.fn(async (_: string, m: string) =>
      m === 'sessions.list'
        ? [thread]
        : m === 'agents.list'
          ? { defaultId: 'one' }
          : m === 'chat.history'
            ? { messages: [], key: thread.key }
            : {},
    );
    const service = { inventory: () => pending, current: async () => local, call } as unknown as Host;
    const chat = new Chat(service, { openBrowser() {}, pickDirectory: async () => undefined });
    const command = (op: string, args = {}) =>
      chat.handle(
        chat.access.owner,
        { op, id: thread.id, key: thread.key, scope: identity(thread), ...args },
        '',
      );
    const loading = command('workspace');
    try {
      await expect(command('history')).resolves.toMatchObject({ messages: [] });
      chat.disconnected('openclaw');
      await expect(command('send', { nonce: crypto.randomUUID(), text: 'do not send' })).rejects.toThrow(
        Denied,
      );
      expect(call.mock.calls.map(([, m]) => m)).not.toContain('chat.send');
      await expect(command('history', { epoch: 1 })).resolves.toMatchObject({ messages: [] });
    } finally {
      finish([local]);
    }
    await expect(loading).resolves.toMatchObject({ connections: 1, agents: [{ epoch: 1 }] });
    const grant = chat.access.request();
    await expect(command('grant', { grant: grant.id, epoch: 1, connections: 0 })).rejects.toThrow(Denied);
    expect(chat.access.get(grant.token).thread).toBeUndefined();
  });
  it('requires the identity that the user actually chose before sharing a Hermes main', async () => {
    const a = { ...local, id: 'hermes', backend: 'hermes' };
    const service = {
      inventory: async () => [a],
      call: async (_: string, m: string) =>
        m === 'sessions.list' ? [{ key: 'main', source: 'bridge' }] : {},
    } as unknown as Host;
    const chat = new Chat(service, { openBrowser() {}, pickDirectory: async () => undefined });
    const g = chat.access.request();
    const scope = identity({ id: 'hermes', key: 'main', nativeMain: true });
    for (const op of ['grant', 'offer', 'history'])
      await expect(
        chat.handle(
          chat.access.owner,
          {
            op,
            id: 'hermes',
            key: 'main',
            scope,
            grant: g.id,
          },
          '',
        ),
      ).rejects.toThrow(Denied);
    expect(chat.access.get(g.token).thread).toBeUndefined();
    const status = (await chat.handle(g.token, { op: 'status' }, '')) as { remainingMs: number };
    expect(status.remainingMs).toBeGreaterThan(0);
    expect(status.remainingMs).toBeLessThanOrEqual(90000);
  });
});

it('preserves a moving page seam but discards old rows on physical session replacement', async () => {
  const page = async (start: number, sessionId?: string, stable = true) =>
    history(
      {
        call: async (_: string, method: string) =>
          method === 'chat.history'
            ? {
                messages: Array.from({ length: 40 }, (_, i) => ({
                  ...(stable && { id: 'row' + (i + start) }),
                  role: 'assistant',
                  text: 'text' + (i + start),
                })),
                sessionId,
              }
            : [],
      } as unknown as Host,
      { ...local, backend: 'hermes' },
      'main',
    );
  const first = await page(41, 'one');
  const second = await page(43, 'one');
  const seam = historyOverlap(first, second);
  expect(seam).toBe(2);
  expect(first.messages.slice(0, seam).concat(second.messages)).toHaveLength(42);
  expect(sameTranscript(first, second, false)).toBe(true);
  expect(sameTranscript(first, await page(41, 'two'), true)).toBe(false);
  expect(historyOverlap(first, await page(43, 'two'))).toBe(-1);
  expect(sameTranscript(await page(41), await page(41), false)).toBe(false);
  expect(historyOverlap(await page(41, undefined, false), await page(43, undefined, false))).toBe(-1);
});

describe('outbox', () => {
  it('always describes the pending or failed message, never labels the next draft as sent', () => {
    const data = new Drafts();
    expect(draftPreview(undefined)).toBeUndefined();
    data.set('a', { text: 'first' });
    const echo = data.begin('a', false)!;
    data.set('a', { ...data.get('a')!, text: 'second' });
    expect(draftPreview(data.get('a'))).toEqual({ label: '发送中', text: 'first' });
    data.settle('a', echo.nonce, 'unknown');
    expect(draftPreview(data.get('a'))).toEqual({ label: '发送待确认', text: 'first' });
    data.settle('a', echo.nonce, 'rejected');
    expect(draftPreview(data.get('a'))).toEqual({ label: '未发送', text: 'first' });
    data.reconcile('a', [{ id: 'u', role: 'user', text: 'first', idempotencyKey: echo.nonce }]);
    expect(draftPreview(data.get('a'))).toEqual({ label: '草稿', text: 'second' });
  });
  const key = 'one';
  function start(queue = false) {
    const d = new Drafts();
    d.set(key, { text: ' first ' });
    const sent = d.begin(key, queue, 'prior')!;
    expect(d.get(key)).toMatchObject({ pending: true, echo: { text: 'first', after: 'prior' }, text: '' });
    d.set(key, { ...d.get(key)!, text: 'next' });
    expect(d.begin(key, false)).toBeUndefined();
    return { d, nonce: sent.nonce };
  }
  it('keeps the next draft when history arrives before acknowledgment', () => {
    const { d, nonce } = start();
    d.reconcile(key, [{ id: 'a', role: 'assistant', text: 'x', idempotencyKey: nonce }]);
    expect(d.get(key)?.pending).toBe(true);
    d.reconcile(key, [{ id: 'b', role: 'user', text: 'first', idempotencyKey: nonce }]);
    expect(d.get(key)).toEqual({ text: 'next' });
    const second = d.begin(key, false);
    d.settle(key, nonce, 'unknown');
    expect(d.get(key)?.echo).toBe(second);
  });
  it('keeps two accepted turns in order even when the same text is sent before history catches up', () => {
    const d = new Drafts();
    const rows = [{ role: 'assistant' as const, id: 'before', text: 'hello' }];
    const timeline = () => {
      const draft = d.get(key)!;
      return pendingTimeline(rows, 'same', draft.previous, draft.echo);
    };
    const send = () => {
      d.set(key, { ...d.get(key), text: 'again' });
      const echo = d.begin(key, false, 'before', 'same')!;
      d.settle(key, echo.nonce, 'accepted');
      return echo.nonce;
    };
    const a = send(),
      b = send();
    expect(timeline().map((row) => row.idempotencyKey)).toEqual([undefined, a, b]);
    expect(pendingTimeline(rows, 'different', d.get(key)?.previous, d.get(key)?.echo)).toEqual(rows);
    const first = { role: 'user' as const, idempotencyKey: a, text: 'again', id: 'a' };
    d.reconcile(key, [first]);
    const draft = d.get(key)!;
    expect(
      pendingTimeline([...rows, first], 'same', draft.previous, draft.echo).map((row) => row.idempotencyKey),
    ).toEqual([undefined, a, b]);
    d.reconcile(key, [first, { ...first, id: 'b', idempotencyKey: b }]);
    expect(timeline()).toEqual(rows);
  });
  it('never automatically resends an unconfirmed prompt or overwrites later typing', () => {
    const { d, nonce } = start();
    d.settle(key, nonce, 'unknown');
    expect(d.begin(key, false)).toBeUndefined();
    expect(d.get(key)?.text).toBe('next');
    d.restore(key);
    expect(d.get(key)?.text).toBe('next');
    d.set(key, { ...d.get(key)!, text: '' });
    d.restore(key);
    expect(d.get(key)).toMatchObject({ text: '', receipt: 'unknown', nonce });
    d.reconcile(key, [{ id: 'later', role: 'user', text: 'first', idempotencyKey: nonce }]);
    expect(d.get(key)).toEqual({ text: '' });
  });
  it('requires confirmation for carried drafts unless the transcript is verified', () => {
    const old = { text: 'next', epoch: 0, source: 'original' };
    expect(changedSource(old, 1, 'original')).toBe(false);
    expect(changedSource(old, 1, 'replacement')).toBe(true);
    expect(changedSource(old, 0, 'replacement')).toBe(true);
    expect(changedSource(old, 1)).toBe(true);
    expect(changedSource(old, 0)).toBe(false);
  });
  it('projects each identical user turn once when an adapter repeats or omits the nonce', async () => {
    const a = { id: 'a', role: 'user' as const, text: 'again', idempotencyKey: 'first' };
    const b = { ...a, id: 'b' };
    const r = { id: 'r', role: 'assistant' as const, text: 'ok' };
    const host = {
      call: async (_: string, m: string) => (m === 'chat.history' ? { messages: [a, r, b] } : []),
    } as unknown as Host;
    const h = await history(host, { ...local, backend: 'deepseek-harness' }, 'same');
    expect(h.messages.map((m) => m.idempotencyKey)).toEqual([undefined, undefined, undefined]);
    // Only the later prompt is on the page, but the service looked up the
    // client key by matching text in a much longer transcript.
    const long = await history(
      {
        call: async (_: string, op: string) =>
          op === 'chat.history' ? { messages: [r, b], sessionId: 'native' } : [],
      } as unknown as Host,
      { ...local, backend: 'deepseek-harness' },
      'same',
    );
    expect(
      pendingTimeline(long.messages, long.transcript, [], { nonce: 'next', text: 'again', after: 'r' }),
    ).toBe(long.messages);
    expect(long.messages[1].idempotencyKey).toBeUndefined();
    const latest = { nonce: 'second', text: 'again' };
    expect(pendingTimeline(h.messages, undefined, [], { ...latest, after: 'r' })).toBe(h.messages);
    const noNonce = [{ ...a, idempotencyKey: undefined }];
    const earlier = [{ nonce: 'first', text: 'again' }];
    expect(pendingTimeline(noNonce, undefined, earlier, latest).map((m) => m.id)).toEqual([
      'a',
      'local-second',
    ]);
    expect(
      pendingTimeline([...noNonce, { ...b, idempotencyKey: undefined }], undefined, earlier, latest),
    ).toHaveLength(2);
  });
  it('restores a rejected send and does not report queued messages as sent', () => {
    const { d, nonce } = start(true);
    d.settle(key, nonce, 'queued');
    expect(d.get(key)).toMatchObject({
      text: 'next',
      queuedText: 'first',
      echo: undefined,
      receipt: 'queued',
    });
    const other = start();
    other.d.settle(key, other.nonce, 'rejected');
    expect(other.d.get(key)).toMatchObject({ text: 'next', echo: { text: 'first' }, receipt: 'rejected' });
    expect(other.d.begin(key, false)).toBeUndefined();
    const only = new Drafts();
    only.set(key, { text: 'first' });
    const rejected = only.begin(key, false)!;
    only.settle(key, rejected.nonce, 'rejected');
    expect(only.get(key)).toMatchObject({ text: 'first', echo: undefined, receipt: 'rejected' });
  });
});
it('keeps pins ahead of direct contacts, recognizes Codex runs in every mode and flattens markdown previews', () => {
  const mirror = {
    ...thread,
    direct: undefined,
    title: '[OpenClaw conversation info] notes',
    mode: 'watch' as const,
    updated: 100,
  };
  const coding = { ...local, backend: 'codex' as const };
  expect(isMirror(mirror, coding)).toBe(true);
  expect(isMirror({ ...mirror, mode: 'send' }, coding)).toBe(true);
  expect(isMirror({ ...mirror, mode: 'queue', title: '  OpenClaw Conversation — test' }, coding)).toBe(true);
  expect(isMirror({ ...mirror, title: ' [OPENCLAW conversation info: sender={}] test' }, coding)).toBe(true);
  for (const title of [
    'Discuss OpenClaw Conversation',
    'OpenClaw conversations',
    'OpenClaw ConversationKit',
    '普通对话',
  ]) {
    expect(isMirror({ ...mirror, title, preview: mirror.title }, coding)).toBe(false);
  }
  expect(isMirror(mirror, local)).toBe(false);
  const pin = { ...mirror, pinned: true, updated: 1 };
  expect([mirror, pin, thread].sort(listOrder((t) => !!t.pinned, true))).toEqual([pin, thread, mirror]);
  expect(previewText('**Done**\n\nNext')).toBe('Done Next');
});

it('sorts the visible list without displacing pins or forcing direct contacts ahead of recent chats', () => {
  const pin = { ...thread, pinned: true, updated: 6 };
  const newChat = { ...thread, direct: undefined, updated: 90 };
  const older = { ...newChat, updated: 2 };
  const order = (by: 'recent' | 'oldest' | 'unread') =>
    [thread, pin, newChat, older].sort(
      listOrder(
        (t) => !!t.pinned,
        true,
        by,
        (t) => t === older,
      ),
    );
  expect(order('recent')).toEqual([pin, newChat, thread, older]);
  expect(order('oldest')).toEqual([pin, older, thread, newChat]);
  expect(order('unread')).toEqual([pin, older, newChat, thread]);
});
