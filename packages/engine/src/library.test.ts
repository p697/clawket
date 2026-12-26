import { afterEach, expect, it, vi } from 'vitest';
import { FakeBackend } from '../test/fake-backend';
import { PHONE, pass, startHub } from '../test/fake-hub';
import type { Finds } from './backend';

const key = 'codex:a';
const reader = { ...PHONE, id: 'reader', write: false };

afterEach(() => vi.useRealTimers());

it('archives locally, tells both devices, survives restart and only resurfaces when attention is required', async () => {
  const backend = new FakeBackend();
  backend.row('a');
  const first = await startHub([backend]);
  const desktop = first.page();
  const phone = first.page(PHONE);
  expect(await first.refusal('archive', { key, on: true }, reader)).toBe('error.viewOnly');
  await first.ask('archive', { key, on: true }, PHONE);
  expect(desktop.item(key)?.archived).toBe(true);
  expect(phone.item(key)?.archived).toBe(true);
  expect(desktop.of('gone')).toEqual([]);
  first.crash();
  const second = await startHub([backend], { home: first.home });
  const open = second.page();
  expect(open.item(key)).toBeUndefined();
  expect((await second.ask('list', { of: 'archived' })).items.map(row => row.key)).toEqual([key]);
  expect(second.page(reader).of('hello')[0].host.can.archive).toBe(true);
  expect((await second.ask('list', { of: 'archived' }, reader)).items).toMatchObject([{ key, may: [] }]);
  expect(await second.refusal('archive', { key, on: false }, reader)).toBe('error.viewOnly');
  await second.ask('archive', { key, on: false });
  expect(open.item(key)?.archived).toBeUndefined();
  await second.ask('archive', { key, on: true });
  backend.begin('a');
  expect(open.item(key)?.archived).toBe(true);
  backend.asks('a', { id: 'question', type: 'question', fields: [] });
  expect(open.item(key)).toMatchObject({ mine: true, state: 'ask' });
  expect(open.item(key)?.archived).toBeUndefined();
  expect(second.state.now.archived).toEqual([]);
});

it('removes only from this inbox, drops stale marks and preserves the original up to its next activity', async () => {
  const backend = new FakeBackend();
  backend.row('a', { folder: '/one', at: 100 });
  backend.write('a', 'user', 'My question');
  const first = await startHub([backend]);
  const window = first.page({ ...PHONE, scope: [{ agent: 'codex', roots: ['/one'] }] });
  expect(window.item(key)).toMatchObject({ removeKind: 'hide' });
  await first.ask('conv', { key });
  await first.ask('mark', { key, what: 'pin', at: 100 });
  await first.ask('mark', { key, what: 'put', at: 100 });
  await first.ask('archive', { key, on: true });
  expect(await first.refusal('remove', { key }, reader)).toBe('error.viewOnly');
  await first.ask('remove', { key });
  expect(window.of('gone')).toEqual([{ t: 'gone', key, why: 'removed' }]);
  expect(await first.refusal('conv', { key })).toBe('route.gone');
  expect(first.state.now).toMatchObject({ pins: [], archived: [], read: {}, put: {} });
  expect(backend.records.history.get('a')).toHaveLength(1);
  expect(backend.contacts).toEqual([]);
  first.crash();
  const second = await startHub([backend], { home: first.home });
  expect(second.page().item(key)).toBeUndefined();
  expect((await second.ask('find', { text: 'question' })).hits).toEqual([]);
  second.crash();
  backend.row('a', { at: 101 });
  const third = await startHub([backend], { home: first.home });
  expect(third.page().item(key)).toMatchObject({ key, at: 101, pinned: false });
});

it('keeps standing and native archived conversations intact, including if an action is forged', async () => {
  const backend = new FakeBackend();
  backend.row('main', { main: true });
  backend.row('other', { archived: true });
  backend.row('job', { job: true, may: [] });
  const { refusal } = await startHub([backend]);
  for (const name of ['main', 'other', 'job']) {
    const key = 'codex:' + name;
    expect(await refusal('archive', { key, on: false })).toBe('error.unsupported');
    expect(await refusal('remove', { key })).toBe('error.unsupported');
    expect(await refusal('reset', { key })).toBe('error.unsupported');
  }
});

it('requires the reset hook, the seat and the row, and refuses to strand a queued or active message', async () => {
  const reset = vi.fn(async (_session: string) => {});
  const backend = Object.assign(new FakeBackend({ agent: 'openclaw', seat: { may: ['reset'] } }), { reset });
  const key = 'openclaw:a';
  backend.row('a', { main: true });
  backend.row('b', { may: [] });
  backend.row('c');
  backend.row('d');
  const { ask, refusal, send, page } = await startHub([backend]);
  expect(page().of('hello')[0]?.host.can.reset).toBe(true);
  expect(await refusal('reset', { key }, reader)).toBe('error.viewOnly');
  expect(await refusal('reset', { key: 'openclaw:b' })).toBe('error.unsupported');
  backend.begin('c');
  await send('openclaw:c', 'Next request');
  expect(await refusal('remove', { key: 'openclaw:c' })).toBe('error.finishFirst');
  expect(await refusal('reset', { key: 'openclaw:c' })).toBe('error.finishFirst');
  backend.asks('d', { id: 'question', type: 'question', fields: [] });
  expect(await refusal('reset', { key: 'openclaw:d' })).toBe('error.finishFirst');
  await ask('reset', { key });
  backend.seat.may = [];
  expect(await refusal('reset', { key })).toBe('error.unsupported');
  expect(reset.mock.calls).toEqual([['a']]);
});

it('searches titles, visible cached turns and a scoped index without opening histories', async () => {
  const find = vi.fn(async (_query: string, _sessions: readonly string[]): Promise<Finds> => ({
    hits: ['a', 'secret'].map(session => ({ session, id: session, text: 'older [word] ' + session, mine: true, at: 10 })),
  }));
  const backend = Object.assign(new FakeBackend(), { find });
  for (const session of ['a', 'secret']) {
    backend.row(session, { folder: '/' + session, title: 'Title [word] ' + session });
    backend.write(session, 'user', 'Recent [WORD] ' + session);
    backend.write(session, 'assistant', 'Answer ' + session);
  }
  const { ask, refusal } = await startHub([backend]);
  const viewer = { ...reader, scope: [{ agent: 'codex', roots: ['/a'] }] };
  await ask('conv', { key });
  await ask('conv', { key: 'codex:secret' });
  const reads = backend.pages.length;
  const { hits, partial } = await ask('find', { text: '[word]' }, viewer);
  expect(partial).toBe(true);
  expect(hits).toHaveLength(3);
  expect(hits.some(hit => hit.text === 'Recent [WORD] a' && hit.turn)).toBe(true);
  expect(hits.some(hit => hit.text === 'older [word] a')).toBe(true);
  expect(JSON.stringify(hits)).not.toContain('secret');
  expect(hits.every(hit => hit.item.may?.length === 0)).toBe(true);
  expect(find.mock.calls).toEqual([['[word]', ['a']]]);
  expect((await ask('find', { key, text: '[word]' }, viewer)).hits).toHaveLength(2);
  expect((await ask('find', { agent: 'pi', text: '[word]' })).hits).toEqual([]);
  expect(await refusal('find', { key: 'codex:secret', text: '[word]' }, viewer)).toBe('route.gone');
  expect(backend.pages).toHaveLength(reads);
});

it('bounds the index search, paginates and retains local results if an index goes away', async () => {
  vi.useFakeTimers();
  const find = vi.fn((_query: string, _sessions: readonly string[]) => new Promise<Finds>(() => {}));
  const backend = Object.assign(new FakeBackend(), { find });
  for (let i = 0; i < 230; i++) backend.row(String(i), { at: i + 1 });
  const { ask } = await startHub([backend]);
  const first = ask('find', { text: 'Title' });
  await pass(3_050);
  const { hits, cursor } = await first;
  expect(find.mock.calls[0]![1]).toHaveLength(200);
  expect(hits).toHaveLength(50);
  expect(cursor).toBeTruthy();
  find.mockRejectedValue(new Error('offline'));
  const second = await ask('find', { text: 'Title', cursor });
  expect(second.hits[0]!.item.key).toBe('codex:179');
  expect(await ask('find', { text: '  ' })).toEqual({ hits: [], partial: true });
});
