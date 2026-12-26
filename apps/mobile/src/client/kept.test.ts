import type { Kept, KeptConv, Up } from '@clawket/inbox';
import { PageStore, type PageDisk } from './kept';

function memory() {
  const files = new Map<string, string>();
  const disk: PageDisk = {
    read: (name) => files.get(name) ?? null,
    write: (name, value) => { if (value === null) files.delete(name); else files.set(name, value); },
  };
  return { files, disk, store: new PageStore(disk) };
}

const saved = (key: string, body = '') => ({ key, at: 1, conv: { key, turns: [body] } } as unknown as KeptConv);
const storeConv = (store: PageStore, key: string, body?: string) =>
  store.keep({ t: 'keep/conv', v: 1, run: 'run', key, conv: saved(key, body) });
const list = (source: string, text = '') => ({
  t: 'keep/list', source, v: 1, run: 'run', list: {
    host: { name: 'Mac' }, me: { id: 'phone' }, asOf: 10,
    items: Array.from({ length: 70 }, (_, i) => ({ key: source + '/hermes:' + i, at: i, agent: 'hermes', title: text })),
  },
} as unknown as Up);
const echo = (source: string) => ({
  nonce: source, key: source + '/hermes:main', text: '未确认', pics: [], at: 1, state: 'unsure' as const,
});
const keepEchoes = (store: PageStore, outbox: Kept['outbox']) => store.keep({ t: 'keep/outbox', v: 1, run: 'run', outbox });

it('recovers the last page and pending messages within the cold-start budget in bytes', () => {
  const { store, disk } = memory();
  const key = 'one/hermes:main';
  storeConv(store, key, '中'.repeat(34000));
  store.keep({ t: 'keep/ui', ui: { key }, v: 1, run: 'run' });
  store.keep({ t: 'keep/pref', name: 'filter', value: 'recent', v: 1, run: 'run' });
  store.keep(list('one'));
  store.keep(list('two', '中'.repeat(2000)));
  store.draft('new', { text: '草稿' }, false);
  keepEchoes(store, [echo('one'), echo('other')]);
  const recovered = new PageStore(disk);
  const { last, prefs } = recovered.boot();
  expect(last.conv?.key).toBe(key);
  expect(last.ui.key).toBe(key);
  expect(last.drafts.new.text).toBe('草稿');
  expect(prefs.filter).toBe('recent');
  expect(last.lists.one.items).toHaveLength(60);
  expect(last.lists.two.items.length).toBeLessThan(60);
  expect(recovered.sources()).toEqual(['one', 'two', 'other']);
  expect(last.outbox).toEqual([echo('one'), echo('other')]);
  expect(Buffer.byteLength(JSON.stringify({ last, prefs }))).toBeLessThan(400 * 1024);
});

it('recovers a valid oversized pending creation separately, keeping its nonce, draft and first page', () => {
  const { disk, store } = memory();
  const text = '图'.repeat(70_000);
  const pending = [{ nonce: 'once', at: 1, text, state: 'unsure' as const, pics: [],
    create: { nonce: 'once', text, agent: 'one/hermes' } }];
  keepEchoes(store, pending);
  store.draft('new', { text: 'Another note' }, false);
  store.keep(list('one'));
  const recovered = new PageStore(disk);
  const { pending: separate, ...boot } = recovered.boot();
  expect(separate).toEqual(pending);
  expect(boot.last.outbox).toEqual([]);
  expect(boot.last.drafts.new.text).toBe('Another note');
  expect(boot.last.lists.one.items).toHaveLength(60);
  expect(Buffer.byteLength(JSON.stringify(boot))).toBeLessThan(400 * 1024);
  recovered.clear();
  expect(new PageStore(disk).boot().pending).toEqual(pending);
  recovered.clear('one');
  expect(new PageStore(disk).boot().pending).toBeUndefined();
});

it('preserves a new draft when it and an earlier pending reply fit individually but not together', () => {
  const { disk, store } = memory();
  const pending = [{ ...echo('one'), text: '甲'.repeat(90_000) }];
  keepEchoes(store, pending);
  store.draft('new', { text: '乙'.repeat(90_000) }, false);
  const { last, pending: separate } = new PageStore(disk).boot();
  expect(separate).toEqual(pending);
  expect(last.drafts.new.text).toBe('乙'.repeat(90_000));
  expect(Buffer.byteLength(JSON.stringify(last))).toBeLessThan(400 * 1024);
});

it('enforces count, byte and per-conversation limits, never returning a different conversation', () => {
  const { store, disk, files } = memory();
  const key = (i: number) => 'one/openclaw:' + i;
  for (let i = 0; i < 81; i++) storeConv(store, key(i));
  expect(new PageStore(disk).conversation(key(0))).toBeNull();
  expect(store.conversation(key(1))).toEqual(saved(key(1)));
  for (let i = 0; i < 20; i++) storeConv(store, key(i), 'x'.repeat(110 * 1024));
  expect(store.conversation(key(0))).toBeNull();
  const bytes = [...files].filter(([k]) => k.startsWith('conv/')).reduce((n, [, v]) => n + Buffer.byteLength(v), 0);
  expect(bytes).toBeLessThanOrEqual(1536 * 1024);
  storeConv(store, key(30), 'x'.repeat(121 * 1024));
  expect(store.conversation(key(30))).toBeNull();
  files.set('conv/' + key(19), files.get('conv/' + key(18))!);
  expect(store.conversation(key(19))).toBeNull();
});

it('resetting a cache preserves drafts and unsent messages, removing a connection clears only its own data', () => {
  const { store, disk, files } = memory();
  for (const id of ['one', 'two']) {
    store.keep(list(id));
    storeConv(store, id + '/hermes:main');
    store.draft(id + '/hermes:main', { text: 'kept only by composerDraftStorage' }, true);
  }
  const both = [echo('one'), echo('two')];
  keepEchoes(store, both);
  store.clear('one');
  store.keep(list('one')); // a late write from the dying page
  keepEchoes(store, both);
  store.draft('new', { text: 'safe' }, false);
  const recovered = new PageStore(disk);
  expect(recovered.sources()).toEqual(['two']);
  expect(recovered.conversation('one/hermes:main')).toBeNull();
  expect(recovered.conversation('two/hermes:main')).not.toBeNull();
  expect([...files.values()].join('')).not.toContain('composerDraftStorage');
  recovered.clear();
  const { last } = new PageStore(disk).boot();
  expect(last.lists).toEqual({});
  expect(last.outbox).toEqual([echo('two')]);
  expect(last.drafts.new.text).toBe('safe');
});

it('ignores corrupt files and keeps outbox separate from the list index', () => {
  const { disk, files, store } = memory();
  keepEchoes(store, [echo('one')]);
  for (const name of ['index', 'prefs', 'drafts', 'ui']) files.set(name, '{');
  expect(new PageStore(disk).boot().last.outbox).toEqual([echo('one')]);
  files.set('outbox', '{"t":"keep/outbox","outbox":[{"state":"oops"}]}');
  expect(new PageStore(disk).boot().last.outbox).toEqual([]);
});

it('preserves the full set of attachment handles across cache clearing, restart and removal of one connection', () => {
  const { disk } = memory();
  const changed = jest.fn();
  const id = 'a'.repeat(32);
  const pic = { id, size: 4, name: 'one.jpg', mime: 'image/jpeg' };
  const first = new PageStore(disk, changed);
  first.draft('one/hermes:main', { text: 'own', pics: [pic] }, true);
  keepEchoes(first, [{ ...echo('two'), pics: [{ ...pic, id: 'b'.repeat(32) }] }]);
  first.clear();
  const restored = new PageStore(disk, changed);
  expect(changed).toHaveBeenLastCalledWith({
    drafts: { 'one/hermes:main': { text: '', pics: [pic] } },
    outbox: [expect.objectContaining({ pics: [{ ...pic, id: 'b'.repeat(32) }] })],
  });
  restored.clear('one');
  expect(changed).toHaveBeenLastCalledWith({ drafts: {}, outbox: [expect.objectContaining({ key: 'two/hermes:main' })] });
});

it('never sweeps picture files using unreadable or uncommitted references', () => {
  const { files, disk } = memory();
  const changed = jest.fn();
  files.set('drafts', '{');
  new PageStore(disk, changed);
  expect(changed).toHaveBeenLastCalledWith(null);
  files.clear();
  const store = new PageStore({ ...disk, write: () => { throw new Error('full'); } }, changed);
  store.draft('new', { text: 'mine' }, false);
  expect(changed).toHaveBeenLastCalledWith(null);
});

it('retains pending share references through a restart without duplicating the private composer text', () => {
  const { disk, store } = memory();
  const shares = [{ id: 'example', text: 'shared', pics: [] }];
  store.draft('one/hermes:main', { text: 'private shared', shares }, true);
  keepEchoes(store, [{ ...echo('two'), shares }]);
  const { last } = new PageStore(disk).boot();
  expect(last.drafts['one/hermes:main']).toEqual({ text: '', shares });
  expect(last.outbox[0].shares).toEqual(shares);
});

it('ignores late drafts from a removed computer and resumes storage on a verified re-pair', () => {
  const { disk, store } = memory();
  const source = 'l0123456789abcdef';
  const key = source + '/hermes:main';
  store.keep(list(source));
  store.draft(key, { text: 'previous' }, false);
  store.clear(source);
  store.draft(key, { text: 'late' }, false);
  expect(new PageStore(disk).boot().last.drafts[key]).toBeUndefined();
  store.paired(source);
  store.keep(list(source));
  store.draft(key, { text: 'again' }, false);
  expect(new PageStore(disk).boot().last.drafts[key]?.text).toBe('again');
});
