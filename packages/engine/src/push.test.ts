import { randomBytes } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import type { Item, News } from '@clawket/inbox';
import { noticeLanguages } from '@clawket/inbox/notice-words';
import { fromBase64Url, KeyPair, seal, toBase64Url, unseal } from '@clawket/link';
import { NOTICE_CHARS } from '@clawket/link/limits';
import { temporaryHome } from '../test/home';
import { FakeHub, item } from '../test/hub';
import { Devices, receiverOf, type DeviceRecord } from './devices';
import type { Hub } from './gate';
import { letter, parcel, registration, type Parcel, type Registration, type Result } from './letter';
import { Push } from './push';
import { Receipts } from './store/receipts';

const reg = (more: Partial<Registration> = {}): Registration => ({
  on: true, kid: randomBytes(8).toString('base64url'), key: randomBytes(32).toString('base64url'),
  platform: 'ios', env: 'sandbox', token: randomBytes(32).toString('hex'), lang: 'zh-Hans',
  need: true, done: true, body: true, ...more,
});
type Scope = DeviceRecord['scope'];
const keyOf = ({ kid, key }: Registration) => ({ kid, key: fromBase64Url(key)! });
const open = (r: Registration, p: Parcel) => unseal(keyOf(r), 'down', fromBase64Url(p.c)!);
const tap = (r: Registration, more: object = {}) => {
  const act = { v: 1, id: '0123456789abcdef', n: 'the-ask', k: 'codex:app', do: 'yes', at: Date.now(), ...more };
  return toBase64Url(Buffer.concat([fromBase64Url(r.kid)!, seal(keyOf(r), 'up', act)]));
};
const question = (): Item => item('codex:app', { state: 'allow', mine: true, ask: 'the-ask', at: Date.now() });
const detail = {
  ask: { id: 'the-ask', type: 'approval' as const, title: 'Write?', kind: 'file' as const, picks: ['once' as const, 'deny' as const] },
  canReply: true,
};

function setup(home = temporaryHome(), sent: object[] = [], scope: Scope = [{ agent: 'codex' }]) {
  vi.useFakeTimers();
  const devices = new Devices(home);
  const d = devices.all[0] ?? devices.admit({
    key: toBase64Url(KeyPair.create().pub), name: 'Tablet', kind: 'tablet', write: true, scope, via: 'code',
  });
  const who = receiverOf(d);
  const rows = [item('codex:app'), item('claude-code:app')];
  const hub: Hub = new FakeHub();
  hub.detail = () => detail;
  const { conversation } = hub;
  hub.conversation = key => key.startsWith('openclaw:') ? { agent: 'openclaw' } : conversation(key);
  const receipts = new Receipts(home);
  const elsewhere = new Set<string>();
  const runs = new Map<string, string>();
  hub.alerts = () => ({ items: rows, fresh: () => true, elsewhere: key => elsewhere.has(key), run: key => runs.get(key) });
  const notify = vi.fn(async (_p: Parcel): Promise<Result> => ({ to: 'sent' }));
  const room = { isOk: true, notify, supports: vi.fn(() => true), register: vi.fn() };
  const push = new Push({
    devices, hub, changed: () => {}, room: () => room,
    request: async (device, name, params) => {
      await receipts.once({ device, nonce: String(params.nonce) }, {
        key: String(params.key),
        work: async mark => { mark(); sent.push({ device, name, params }); return {}; },
        proof: async () => undefined,
      });
      return { ok: true, json: {} };
    },
  });
  const tick = async (ms = 0) => {
    vi.advanceTimersByTime(ms);
    push.tick();
    await vi.advanceTimersByTimeAsync(0);
  };
  return { devices, elsewhere, push, rows, runs, who, sent, room, tick, end: () => { push.close(); devices.end(); receipts.end(); } };
}

afterEach(() => { vi.useRealTimers(); });

it('validates each platform, and keeps keys, tokens and the exact environment together', () => {
  expect(registration(reg({ env: undefined }))).toBeUndefined();
  expect(registration(reg({ kid: 'abc' }))).toBeUndefined();
  expect(registration(reg({ token: 'oops' }))).toBeUndefined();
  expect(registration(reg({ key: 'bad' }))).toBeUndefined();
  const android = reg({ platform: 'android', env: undefined, token: 'a'.repeat(120) });
  expect(registration(android)).toEqual(android);
});

it('words alerts in all languages, hides bodies, and drops buttons before truncating a long request', () => {
  const item = question();
  const news: News[] = [{ kind: 'need', item, id: 'the-ask' }];
  expect(noticeLanguages).toHaveLength(19);
  for (const lang of noticeLanguages) {
    const r = reg({ lang });
    const notice = letter(r, news, detail, Date.now());
    expect(notice.t).toContain('Codex');
    expect(notice.acts?.map(a => a.id)).toEqual(['yes', 'no']);
    expect(notice.acts?.every(a => a.name && !a.name.includes('notify.'))).toBe(true);
    const hidden = letter({ ...r, body: false }, news, detail, Date.now());
    expect(hidden.b).toBe('');
    expect(hidden.acts).toBeUndefined();
    expect(hidden.s).toBeUndefined();
    const large = parcel(r, { ...notice, b: '中文 مرحبا'.repeat(1200) }, 'x', { loud: true, sound: false, keep: 60 })!;
    expect(large.c.length).toBeLessThanOrEqual(NOTICE_CHARS);
    expect(open(r, large)).not.toHaveProperty('acts');
  }
});

it('filters badge and alerts by effective grants and account, then tidies resolved entries', async () => {
  const { push, room, who, rows, tick, end } = setup();
  const r = reg();
  await push.set(who, r);
  await tick();
  rows[0] = question();
  rows[1] = { ...question(), key: 'claude-code:app', agent: 'claude-code' };
  await tick(10);
  expect(room.notify).not.toHaveBeenCalled();
  await tick(3000);
  expect(room.notify).toHaveBeenCalledTimes(1);
  const p = room.notify.mock.calls[0][0];
  expect(p).toMatchObject({ badge: 1, loud: true, sound: true });
  expect(JSON.stringify(p)).not.toContain('codex:app');
  expect(open(r, p)).toMatchObject({ k: 'codex:app', n: 'the-ask', b: 'Write?' });
  rows[0] = item('codex:app');
  await tick(100);
  expect(room.notify.mock.calls[1][0]).toMatchObject({ tidy: true, badge: 0 });
  await push.set(who, reg({ agents: [] }));
  await tick();
  rows[0] = question();
  await tick(10);
  await tick(3000);
  expect(room.notify).toHaveBeenCalledTimes(2);
  end();
});

it('honours desktop and phone activity until their deadlines and never gives a read-only phone buttons', async () => {
  const { push, room, devices, who, rows, tick, end } = setup();
  const r = reg();
  devices.change(who.id, { write: false });
  await push.set(who, r);
  await tick();
  await push.presence({ idle: 1, locked: false });
  rows[0] = question();
  await tick(10);
  await tick(3000);
  expect(room.notify).not.toHaveBeenCalled();
  await tick(38_000);
  expect(open(r, room.notify.mock.calls[0][0])).not.toHaveProperty('acts');
  push.active(who.id, true);
  rows[0] = { ...question(), ask: 'two' };
  await tick(10);
  await tick(3000);
  expect(room.notify).toHaveBeenCalledTimes(1);
  await tick(42_000);
  push.active(who.id, false); // Visit reports the last ping's expiry.
  rows[0] = { ...question(), ask: 'three' };
  await tick(10);
  await tick(3000);
  expect(room.notify).toHaveBeenCalledTimes(2);
  end();
});

it('retries the identical ciphertext at most three times and forgets only an invalidated address', async () => {
  const { push, who, room, tick, rows, end } = setup();
  const r = reg();
  await push.set(who, r);
  await tick();
  rows[0] = question();
  room.notify.mockResolvedValue({ to: 'retry', after: 3 });
  await tick(1);
  for (let i = 0; i < 7; i++) await tick(3000);
  expect(room.notify).toHaveBeenCalledTimes(4);
  expect(new Set(room.notify.mock.calls.map(([p]) => p.c)).size).toBe(1);
  room.notify.mockResolvedValue({ to: 'refused' });
  await expect(push.test(who)).rejects.toThrow('notify.tryRefused');
  expect(push.kids()).toEqual([r.kid]);
  room.notify.mockResolvedValue({ to: 'gone' });
  await expect(push.test(who)).rejects.toThrow('notify.tryGone');
  expect(push.kids()).toEqual([]);
  end();
});

it('checks the current request, rights, delay, rollover and durable receipt before acting', async () => {
  const home = temporaryHome(), a = setup(home);
  const r = reg(), next = reg();
  await a.push.set(a.who, r);
  a.rows[0] = question();
  const body = tap(r);
  const answer = async (raw: string) => unseal(keyOf(r), 'back', fromBase64Url((await a.push.act(raw))!)!);
  expect(await a.push.act(tap(reg()))).toBeUndefined();
  expect(await answer(tap(r, { id: 'a'.repeat(16), n: 'other' }))).toMatchObject({ ok: false, how: 'gone' });
  expect(await answer(tap(r, { id: 'b'.repeat(16), at: Date.now() - 301_000 }))).toMatchObject({ ok: false });
  await a.push.set(a.who, next);
  expect(a.push.kids()).toEqual([next.kid, r.kid]);
  expect(await answer(body)).toMatchObject({ ok: true });
  expect(await answer(body)).toMatchObject({ ok: true });
  a.end();
  const b = setup(home, a.sent);
  b.rows[0] = question();
  await b.push.act(body);
  b.devices.change(b.who.id, { write: false });
  await b.push.act(tap(next, { id: 'c'.repeat(16) }));
  expect(b.sent).toHaveLength(1);
  expect(b.sent[0]).toMatchObject({ name: 'answer', params: { pick: 'once' } });
  vi.advanceTimersByTime(86_400_001);
  expect(b.push.kids()).toEqual([next.kid]);
  expect(await b.push.act(body)).toBeUndefined();
  await b.push.set(b.who, { on: false });
  expect(b.push.kids()).toEqual([]);
  b.end();
});

const person = { kind: 'person', id: 'main', name: 'Molly' } as const;
const molly = (more: Partial<Item> = {}): Item => item('openclaw:main', { title: 'Molly', main: true, place: person, ...more });

it('gives an assistant its name, and its words in the main conversation the sound of a message', async () => {
  const { push, room, who, rows, elsewhere, tick, end } = setup(undefined, undefined, [{ agent: 'openclaw' }]);
  const r = reg({ lang: 'en' });
  rows.splice(0, 2, molly(), item('openclaw:trip', { title: 'A trip', place: person }), item('openclaw:news', { title: 'News', place: person, job: true }));
  await push.set(who, r);
  await tick();
  const told = async (index: number, more: Partial<Item>) => {
    const before = room.notify.mock.calls.length;
    rows[index] = { ...rows[index]!, at: Date.now(), unread: true, ...more };
    await tick(1);
    await tick(61_000);
    return room.notify.mock.calls.slice(before).map(([p]) => ({ loud: p.loud, sound: p.sound, keep: p.keep, ...open(r, p) as object }));
  };
  expect(await told(0, { state: 'done', line: 'Your train is late' })).toMatchObject([{ t: 'Molly', b: 'Your train is late', loud: true, sound: true, keep: 3 * 86_400 }]);
  expect(await told(0, { state: 'ask', mine: true, line: 'Two trains', need: 'Which train?' })).toMatchObject([{ t: 'Molly', b: 'Which train?', loud: true, sound: true }]);
  // Finished work elsewhere comes without a sound and names its conversation.
  const [quiet] = await told(1, { state: 'done', line: 'Booked' });
  expect(quiet).toMatchObject({ t: 'Molly', s: 'A trip', b: 'Booked', loud: false, sound: false });
  expect(await told(2, { state: 'done', line: 'Nothing new' })).toEqual([]);
  expect(await told(2, { state: 'stuck', mine: true, line: 'It failed' })).toMatchObject([{ t: 'Molly', s: 'News', b: 'It failed', loud: true, sound: true }]);
  // A channel has rung for it already. A request holds the assistant up all the same.
  elsewhere.add('openclaw:main');
  expect(await told(0, { state: 'done', mine: false, need: undefined })).toEqual([]);
  expect(await told(0, { state: 'allow', mine: true, ask: 'q1' })).toHaveLength(1);
  const hidden = letter({ ...r, body: false }, [{ item: molly({ line: 'Private' }), kind: 'done', id: 'x' }], detail, 0);
  expect(hidden).toMatchObject({ t: 'Molly', b: 'New message' });
  expect(JSON.stringify(hidden)).not.toContain('Private');
  end();
});

it('counts the finished work of all coding Agents up in one notification', async () => {
  const { push, room, who, rows, tick, end } = setup(undefined, undefined, [{ agent: 'codex' }, { agent: 'claude-code' }]);
  const r = reg({ lang: 'en' });
  await push.set(who, r);
  await tick();
  const finish = async (index: number) => {
    rows[index] = { ...rows[index]!, state: 'done', unread: true, at: Date.now() };
    await tick(1);
    await tick(3000);
  };
  await finish(0);
  await finish(1);
  const [first, second] = room.notify.mock.calls.map(([p]) => p);
  expect(open(r, first)).toMatchObject({ t: 'Codex is done', k: 'codex:app' });
  expect(open(r, second)).toMatchObject({ t: 'On your computer', b: '2 things are done', ks: ['claude-code:app', 'codex:app'] });
  expect([first.same, first.loud]).toEqual([second.same, false]);
  end();
});

it('tells what still waits once more after the phone was in front, without a sound and in the same place', async () => {
  const { push, room, who, rows, tick, end } = setup();
  await push.set(who, reg());
  await tick();
  rows[0] = { ...question(), unread: true };
  await tick(1);
  await tick(3000);
  const back = async () => {
    push.active(who.id, true);
    // The phone registers again as soon as it is there.
    await push.set(who, reg());
    await tick(1000);
    push.active(who.id, false);
    await tick(1);
    await tick(3000);
  };
  await back();
  expect(room.notify).toHaveBeenCalledTimes(2);
  expect(room.notify.mock.calls[1][0]).toMatchObject({ loud: true, sound: false });
  await back();
  expect(room.notify).toHaveBeenCalledTimes(2);
  rows[0] = { ...question(), ask: 'next', unread: true };
  await tick(1);
  await tick(3000);
  rows[0] = { ...rows[0], unread: false };
  await back();
  expect(room.notify).toHaveBeenCalledTimes(3);
  end();
});

it('tells a second reply that began and ended between two looks', async () => {
  const { push, room, who, rows, runs, tick, end } = setup();
  await push.set(who, reg());
  await tick();
  const reply = async (run: string) => {
    runs.set('codex:app', run);
    rows[0] = item('codex:app', { state: 'done', unread: true, at: Date.now() });
    await tick(10);
    await tick(3000);
  };
  await reply('r1');
  expect(room.notify).toHaveBeenCalledTimes(1);
  await reply('r1');
  expect(room.notify).toHaveBeenCalledTimes(1);
  await reply('r2');
  expect(room.notify).toHaveBeenCalledTimes(2);
  end();
});

it('says why a test cannot arrive', async () => {
  const { push, room, who, end } = setup();
  await expect(push.test(who)).rejects.toThrow('notify.tryOff');
  room.supports.mockReturnValue(false);
  await expect(push.test(who)).rejects.toThrow('notify.tryNoService');
  await expect(push.set(who, reg())).rejects.toThrow('notify.tryNoService');
  room.isOk = false;
  await expect(push.test(who)).rejects.toThrow('notify.tryAway');
  Object.assign(room, { isOk: true });
  room.supports.mockReturnValue(true);
  const r = reg();
  await push.set(who, r);
  push.active(who.id, true);
  expect(await push.test(who)).toEqual({});
  expect(room.supports).toHaveBeenLastCalledWith('ios', 'sandbox');
  expect(open(r, room.notify.mock.calls[0][0])).toMatchObject({ test: true, t: '收到了' });
  room.notify.mockResolvedValue({ to: 'retry' });
  await expect(push.test(who)).rejects.toThrow('notify.tryLater');
  end();
});
