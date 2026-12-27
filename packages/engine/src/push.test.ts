import { randomBytes } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import type { Item, News } from '@clawket/inbox';
import { noticeLanguages } from '@clawket/inbox/notice-words';
import { fromBase64Url, KeyPair, seal, toBase64Url, unseal } from '@clawket/link';
import { NOTICE_CHARS } from '@clawket/link/limits';
import { temporaryHome } from '../test/home';
import { FakeHub, item } from '../test/hub';
import { Devices, receiverOf } from './devices';
import type { Hub } from './gate';
import { letter, parcel, registration, type Parcel, type Registration, type Result } from './letter';
import { Push } from './push';
import { Receipts } from './store/receipts';

const reg = (more: Partial<Registration> = {}): Registration => ({
  on: true, kid: randomBytes(8).toString('base64url'), key: randomBytes(32).toString('base64url'),
  platform: 'ios', env: 'sandbox', token: randomBytes(32).toString('hex'), lang: 'zh-Hans',
  need: true, done: true, body: true, ...more,
});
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

function setup(home = temporaryHome(), sent: object[] = []) {
  vi.useFakeTimers();
  const devices = new Devices(home);
  const d = devices.all[0] ?? devices.admit({
    key: toBase64Url(KeyPair.create().pub), name: 'Tablet', kind: 'tablet', write: true, scope: [{ agent: 'codex' }], via: 'code',
  });
  const who = receiverOf(d);
  const rows = [item('codex:app'), item('claude-code:app')];
  const hub: Hub = new FakeHub();
  hub.alerts = () => ({ items: rows, fresh: () => true });
  hub.detail = () => detail;
  const receipts = new Receipts(home);
  const notify = vi.fn(async (_p: Parcel): Promise<Result> => ({ to: 'sent' }));
  const room = { notify, supports: vi.fn(() => true), register: vi.fn() };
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
  return { devices, push, rows, who, sent, room, tick, end: () => { push.close(); devices.end(); receipts.end(); } };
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
    const large = parcel(r, { ...notice, b: '中文 مرحبا'.repeat(1200) }, 'x', true, false)!;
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
  await expect(push.test(who)).rejects.toThrow();
  expect(push.kids()).toEqual([r.kid]);
  room.notify.mockResolvedValue({ to: 'gone' });
  await expect(push.test(who)).rejects.toThrow();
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
