import { describe, expect, it } from 'vitest';
import { draftSnippet } from '../src/inbox';
import { identity, MAX_MESSAGE_CHARS, type Agent, type Thread } from '../src/model';
import { filterRecipients, recipientChoices, recipientOrder, reviewedSource } from '../src/recipients';
import { changedSource, draftLines, Drafts, outgoingText, scopedDraft } from '../src/outbox';

const key = 'current';
const quote = { text: '取货后，九点见。\n带上手推车。' };
const note = '可以推迟一个小时吗？';
const original = { text: note, quote, epoch: 2, source: 'market' };
const wire = '> 取货后，九点见。\n> 带上手推车。\n\n' + note;

function send(queue = false) {
  const drafts = new Drafts();
  drafts.set(key, original);
  const echo = drafts.begin(key, queue, undefined, 'market')!;
  expect(echo.text).toBe(wire);
  return { drafts, echo };
}

describe('choosing a destination', () => {
  const agent: Agent = {
    id: 'studio',
    backend: 'pi',
    label: 'Pi',
    connected: true,
    installed: true,
    images: true,
    epoch: 3,
    create: true,
    projects: [],
    sessions: [],
  };
  const original: Thread = {
    id: 'studio', key: 'source', title: '起点', mode: 'send', active: false, updated: 7, preview: '',
  };
  const first = { ...original, key: 'one', title: '计划' };
  const second = { ...first, key: 'two', mode: 'queue' as const };
  const reading = { ...first, key: 'other', title: '灵感', mode: 'watch' as const };
  const order = recipientOrder([original, second, first, reading], () => agent, identity(original));

  it('distinguishes equal sources without adding a project or computer to the message', () => {
    const work = { ...agent, machine: 'Studio', project: '/private/project' };
    const shared = { ...first, project: { id: 'hidden', name: '市集', available: true } };
    const from = reviewedSource(shared, [second, shared], () => work);
    expect(from).toEqual({ attribution: '引用自 Pi #1 · 计划', project: '市集' });
    expect(reviewedSource(second, [shared, second], () => work).attribution).toBe('引用自 Pi #2 · 计划');
    expect(reviewedSource(shared, [shared], () => work)).toEqual({ attribution: '引用自 计划' });
    const other = { ...second, id: 'other' };
    expect(reviewedSource(shared, [other, shared], t => t === shared ? work : { ...work, backend: 'codex' })
      .attribution).toBe('引用自 Pi · 计划');
  });

  it('lets the user find a named OpenClaw recipient without adding it to the quoted task', () => {
    const work = { ...agent, backend: 'openclaw' as const };
    const shared = { ...first, openClawName: 'Bento' };
    const rows = [shared, original];
    const order = recipientOrder(rows, () => work, identity(original));
    const choices = recipientChoices(order, rows, [work], 'Studio');
    expect(filterRecipients(choices, 'Bento')).toMatchObject([{ title: '计划', label: 'Bento · OpenClaw' }]);
    expect(reviewedSource(shared, rows, () => work)).toEqual({ attribution: '引用自 计划' });
  });
  it('keeps equal titles distinguishable and in place if the inbox reorders or grows', () => {
    const changed = [{ ...first, updated: 91 }, original, { ...reading, mode: 'send' as const }, second];
    const destinations = recipientChoices(order, changed, [agent], 'Studio');
    expect(destinations.map(({ t, ordinal }) => [t.key, ordinal])).toEqual([['two', 2], ['one', 1]]);
    expect(destinations[0]!.label).toBe('Pi');
    expect(filterRecipients(destinations, '计划 #2')).toEqual([destinations[0]]);
  });

  it('keeps the conversation number out of a numbered connection caption', () => {
    const one = { ...agent, project: '/private/a/海报' };
    const two = { ...agent, id: 'studio-two', project: '/private/b/海报' };
    const destinations = recipientChoices(order, [second, first], [two, one], 'Studio');
    expect(destinations[0]).toMatchObject({ title: '计划', ordinal: 2, label: 'Pi · 海报 1' });
    expect(filterRecipients(destinations, '海报 #2')).toEqual([destinations[0]]);
    expect(filterRecipients(destinations, '#1')).toEqual([destinations[1]]);
  });

  it('counts the source and read-only peers before excluding them from the picker', () => {
    const source = { ...first, key: 'a' };
    const watch = { ...first, key: 'b', mode: 'watch' as const };
    const target = { ...first, key: 'c' };
    const rows = [target, watch, source];
    const order = recipientOrder(rows, () => agent, identity(source));
    const choices = recipientChoices(order, rows, [agent], 'Studio');
    expect(choices.map(({ t, ordinal }) => [t.key, ordinal])).toEqual([['c', 3]]);
    expect(filterRecipients(choices, '#3')).toEqual(choices);
    expect(recipientChoices(order, [target], [agent], 'Studio')[0]?.ordinal).toBeUndefined();
  });

  it('searches the visible snippet of equal names without renumbering or searching hidden bodies', () => {
    const other = { ...second, preview: '报名页草图在这里。' };
    const destinations = recipientChoices(order, [other, first], [agent], 'Studio');
    expect(filterRecipients(destinations, 'pi 报名').map(c => c.ordinal)).toEqual([2]);
    expect(filterRecipients(recipientChoices(order, [other], [agent], 'Studio'), '报名')).toEqual([]);
  });

  it('rejects a disconnected, read-only, replaced or moved destination', () => {
    expect(recipientChoices(order, [first], [], '')).toEqual([]);
    expect(recipientChoices(order, [first], [{ ...agent, connected: false }], '')).toEqual([]);
    expect(recipientChoices(order, [first], [{ ...agent, epoch: 4 }], '')).toEqual([]);
    expect(recipientChoices(order, [{ ...first, mode: 'watch' }], [agent], '')).toEqual([]);
    expect(recipientChoices(order, [{ ...second, project: { id: 'new', name: 'new', available: true } }], [agent], '')).toEqual([]);
  });
});

describe('quoted drafts', () => {
  it('shows the question in a compact preview and keeps source and passage hits visible', () => {
    const attributed = '引用自 春日市集\n' + wire;
    expect(draftSnippet(attributed, '')).toBe(note);
    expect(draftSnippet(attributed, '草稿')).toBe(note);
    expect(draftSnippet(wire, '一个小时')).toBe(note);
    expect(draftSnippet(attributed, '春日市集')).toBe(attributed);
    expect(draftSnippet(wire, '手推车')).toBe(wire);
    expect(draftSnippet('> 未写追问', '')).toBe('> 未写追问');
  });

  it('retains the next quote when a queue receipt no longer belongs to this connection', () => {
    const stored = { ...original, receipt: 'queued' as const, queuedText: 'earlier' };
    expect(draftLines(stored)).toEqual([
      { label: '草稿', text: wire },
      { label: '已入队', text: 'earlier' },
    ]);
    const next = scopedDraft(stored, 'send', 3, 'next');
    expect(next.quote).toBe(quote);
    expect(changedSource(next, 3, 'next')).toBe(true);
    expect(draftLines(next)).toEqual([{ label: '草稿', text: wire }]);
  });

  it('makes the quote searchable even before a comment is written', () => {
    expect(draftLines({ text: '', quote })).toEqual([{ label: '草稿', text: wire.split('\n\n')[0] }]);
  });

  it('preserves the comment when cancelling and uses ordinary Markdown when sending', () => {
    expect(outgoingText(original)).toBe(wire);
    expect(outgoingText({ ...original, quote: undefined })).toBe(note);
    expect(outgoingText({ text: '', quote })).toBe(wire.split('\n\n')[0]);
    expect(outgoingText({ text: note, quote: { ...quote, attribution: '引用自 春日市集' } })).toBe(
      '引用自 春日市集\n' + wire,
    );
    const { drafts } = send();
    expect(drafts.get(key)?.quote).toBeUndefined();
    expect(drafts.get(key)?.text).toBe('');
  });

  it('holds quote-only drafts to the same connection and transcript checks as typed text', () => {
    const draft = { ...original, text: '' };
    expect(changedSource(draft, 3)).toBe(true);
    expect(changedSource(draft, 2, 'other')).toBe(true);
    expect(changedSource(draft, 3, 'market')).toBe(false);
  });

  it('rejects overlong combinations before clearing anything and allows the exact boundary', () => {
    const drafts = new Drafts();
    const text = 'x'.repeat(MAX_MESSAGE_CHARS - 5);
    const draft = { text, quote: { text: 'xy' } };
    drafts.set(key, draft);
    expect(drafts.begin(key, false)).toBeUndefined();
    expect(drafts.begin(key, true)).toBeUndefined();
    expect(drafts.get(key)).toBe(draft);
    drafts.set(key, { text, quote: { text: 'x' } });
    expect(drafts.begin(key, false)?.text.length).toBe(MAX_MESSAGE_CHARS);
  });

  it('restores a rejected message as a removable quote and an editable comment', () => {
    const { drafts, echo } = send();
    drafts.settle(key, echo.nonce, 'rejected');
    expect(drafts.get(key)).toMatchObject({ ...original, receipt: 'rejected' });
    expect(drafts.begin(key, false)?.text).toBe(wire);
  });

  it('protects a new quote-only draft during late rejection, explicit restore and dismissal', () => {
    const { drafts, echo } = send();
    const next = { text: '第二次取货' };
    drafts.set(key, { ...drafts.get(key)!, quote: next });
    drafts.settle(key, echo.nonce, 'rejected');
    drafts.restore(key);
    expect(drafts.get(key)).toMatchObject({ quote: next, text: '', echo });
    drafts.dismiss(key, echo.nonce);
    expect(drafts.get(key)?.echo).toBeUndefined();
    expect(drafts.get(key)?.quote).toBe(next);
  });

  it('restores the first quote only after the next draft is intentionally cleared', () => {
    const { drafts, echo } = send();
    drafts.set(key, { ...drafts.get(key)!, text: 'next' });
    drafts.settle(key, echo.nonce, 'rejected');
    drafts.set(key, { ...drafts.get(key)!, text: '' });
    drafts.restore(key);
    expect(drafts.get(key)).toMatchObject(original);
    expect(drafts.get(key)?.echo).toBeUndefined();
  });

  it('confirms the exact earlier send without losing a quote added since then', () => {
    const { drafts, echo } = send();
    const next = { text: '给另一条回复提问' };
    drafts.settle(key, echo.nonce, 'unknown');
    drafts.set(key, { ...drafts.get(key)!, quote: next, text: 'next' });
    expect(
      drafts.reconcile(key, [{ id: 'real', role: 'user', text: wire, idempotencyKey: echo.nonce }]),
    ).toBe(echo.nonce);
    expect(drafts.get(key)).toMatchObject({ quote: next, text: 'next' });
    expect(drafts.get(key)?.echo).toBeUndefined();
  });

  it('keeps a queued submission and a subsequent comment separate', () => {
    const { drafts, echo } = send(true);
    drafts.set(key, { ...drafts.get(key)!, text: 'later' });
    drafts.settle(key, echo.nonce, 'queued');
    expect(drafts.get(key)).toMatchObject({ text: 'later', queuedText: wire, receipt: 'queued' });
    expect(drafts.get(key)?.quote).toBeUndefined();
  });
});
