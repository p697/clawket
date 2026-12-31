import { createHash, generateKeyPairSync, randomBytes, verify, type KeyObject } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { NOTICE_CHARS } from '@clawket/link/limits';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Limiter } from '../src/limiter';
import { readNotice } from '../src/notice';
import { Room } from '../src/room';
import { Signer } from '../src/signer';
import { FakeSocket, FakeState, pass } from './fake';
import { Identity } from './relay';

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOST = 'relay.example.com';

const apple = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const appleTest = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const google = generateKeyPairSync('rsa', { modulusLength: 2048 });
const pem = (key: KeyObject): string => key.export({ type: 'pkcs8', format: 'pem' }).toString();
const ACCOUNT = { project_id: 'example-project', client_email: 'push@example.com', private_key: pem(google.privateKey) };
const SECRETS = {
  APNS_KEY: pem(apple.privateKey), APNS_KEY_ID: 'KEYID', APNS_TEAM: 'TEAMID', APNS_TOPIC: 'com.example.app',
  APNS_SANDBOX_KEY: pem(appleTest.privateKey), APNS_SANDBOX_KEY_ID: 'TESTID',
  FCM_SERVICE_ACCOUNT: JSON.stringify(ACCOUNT),
};

/** What went out, in order. */
interface Sent {
  url: string;
  headers: Headers;
  body: string;
}
type Reply = { status: number; body?: unknown; headers?: Record<string, string>; cut?: true } | Error;

let sent: Sent[];
/** What Apple, Google and Google's sign-in answer next. When empty, everything goes well. */
let replies: Reply[];
/** Access that is not taken any more, whoever shows it. */
let expired: Set<string>;
/** How often Google gave access. */
let given: number;
let log: string[];
let env: Record<string, unknown>;
let objects: Map<string, { state: FakeState; object: Limiter | Signer }>;
const RealResponse = Response;

const isSignIn = ({ url }: Sent) => url.endsWith('/token');
const notices = () => sent.filter((one) => !isSignIn(one));
const signIns = () => sent.filter(isSignIn);
const error = (errorCode: string) => ({ error: { details: [{ '@type': 'other' }, { '@type': 'FcmError', errorCode }] } });

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 25, 12) });
  vi.stubGlobal('WebSocketPair', class { 0 = new FakeSocket(); 1 = new FakeSocket(); });
  vi.stubGlobal('WebSocketRequestResponsePair', class {});
  vi.stubGlobal('Response', class { constructor(readonly body: unknown, readonly init: { status: number }) {} });
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const one = { url, headers: new Headers(init.headers), body: String(init.body) };
    sent.push(one);
    const access = { access_token: `access-${isSignIn(one) ? ++given : given}`, expires_in: 3600 };
    if (expired.has(one.headers.get('authorization') ?? '')) {
      return new RealResponse('{"reason":"ExpiredProviderToken"}', { status: url.includes('/v1/') ? 401 : 403 });
    }
    const reply = replies.shift() ?? { status: 200, body: isSignIn(one) ? access : {} };
    if (reply instanceof Error) throw reply;
    // The status arrived, and then the connection broke.
    const broken = () => new ReadableStream({ pull: (stream) => stream.error(new TypeError('terminated')) });
    return new RealResponse(reply.cut ? broken() : JSON.stringify(reply.body ?? {}), reply);
  });
  [sent, replies, expired, given, log, objects] = [[], [], new Set(), 0, [], new Map()];
  const namespace = (Class: typeof Limiter | typeof Signer) => ({
    getByName(name: string) {
      if (!objects.has(name)) {
        const state = new FakeState();
        objects.set(name, { state, object: new Class(state as never, env as never) });
      }
      return objects.get(name)!.object;
    },
  });
  env = {
    ...SECRETS, LIMITS: namespace(Limiter), SIGNER: namespace(Signer),
    COUNTS: { writeDataPoint: ({ indexes }: { indexes: string[] }) => void log.push(indexes[0]!) },
  };
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const kid = randomBytes(8).toString('base64url');
const token = randomBytes(32).toString('hex');
const phone = `${randomBytes(12).toString('base64url')}:${randomBytes(100).toString('base64url')}`;
const c = randomBytes(284).toString('base64url');
const base = { kid, c, sound: true, loud: true, thread: 'thread-hash', same: 'same-hash', keep: 600 };
const iphone = { platform: 'ios', env: 'production', token, ...base };
const android = { platform: 'android', token: phone, ...base };

/** One computer in its own room. */
class House {
  readonly state = new FakeState();
  readonly identity = new Identity();
  socket!: FakeSocket;
  room!: Room;
  #n = 0;

  constructor(readonly host = HOST) {
    this.wake();
  }

  /** The object as after a hibernation. */
  wake(): this {
    this.room = new Room(this.state as never, env as never);
    return this;
  }

  say(message: object, socket = this.socket) {
    return this.room.webSocketMessage(socket as never, JSON.stringify(message));
  }

  async dial(side: 'computer' | 'device'): Promise<FakeSocket> {
    const known = this.state.getWebSockets().length;
    const headers = { 'x-room': this.identity.room, 'x-host': this.host, 'x-address': `192.0.2.${randomBytes(1)[0]}` };
    await this.room.fetch(new Request(`https://room/${side}`, { headers }));
    return this.state.getWebSockets()[known]!;
  }

  async computer(kids: string[] | undefined = [kid]): Promise<this> {
    this.socket = await this.dial('computer');
    await this.say(this.identity.proof(this.host, this.socket.said[0]!.nonce as string));
    if (kids) await this.say({ t: 'keys', kids });
    return this;
  }

  /** Sends one notification and returns what the computer hears about it. */
  async push(p: unknown): Promise<object> {
    const n = ++this.#n;
    await this.say({ t: 'push', n, p });
    const { t, n: _, ...result } = this.socket.said.find((word) => word.t === 'pushed' && word.n === n)!;
    return result;
  }

  time(ms: number) {
    Object.defineProperty(this.socket, 'lastPing', { get: () => new Date(), configurable: true });
    return pass(ms, this.state, () => this.room);
  }
}

const house = (host?: string) => new House(host).computer();

/** Reads a signed token as Apple and Google do. */
function readJwt(jwt: string, key: KeyObject): { head: object; claims: Record<string, unknown> } {
  const [head = '', claims = '', signature = ''] = jwt.split('.');
  const with_ = key.asymmetricKeyType === 'ec' ? { key, dsaEncoding: 'ieee-p1363' as const } : key;
  expect(verify('sha256', Buffer.from(`${head}.${claims}`), with_, Buffer.from(signature, 'base64url'))).toBe(true);
  const read = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString());
  return { head: read(head), claims: read(claims) };
}

describe('an iPhone', () => {
  it('gets the sealed text, and in the open only where, when and a phrase to fall back to', async () => {
    const mine = await house();
    expect(await mine.push({ ...iphone, badge: 3, title: 'Secret title' })).toEqual({ to: 'sent' });
    const { url, headers, body } = sent[0]!;
    expect(url).toBe(`https://api.push.apple.com/3/device/${token}`);
    expect(JSON.parse(body)).toEqual({
      aps: { alert: { 'loc-key': 'notify.other' }, 'mutable-content': 1, badge: 3, sound: 'default', 'interruption-level': 'active', 'thread-id': 'thread-hash' },
      kid, c,
    });
    const { authorization, ...rest } = Object.fromEntries([...headers].filter(([name]) => name !== 'content-type'));
    const now = Date.now() / 1000;
    expect(rest).toEqual({
      'apns-topic': 'com.example.app', 'apns-push-type': 'alert', 'apns-priority': '10', 'apns-collapse-id': 'same-hash', 'apns-expiration': String(now + 600),
    });
    const [scheme, jwt = ''] = authorization!.split(' ');
    expect([scheme, readJwt(jwt, apple.publicKey)]).toEqual(['bearer', { head: { alg: 'ES256', typ: 'JWT', kid: 'KEYID' }, claims: { iss: 'TEAMID', iat: now } }]);
    expect(log).toContain('ios.sent');
  });

  it('is not woken by a quiet one, and shows nothing for one that tidies up', async () => {
    const mine = await house();
    await mine.push({ ...iphone, env: 'sandbox', sound: false, loud: false });
    await mine.push({ ...iphone, badge: 0, tidy: true });
    await mine.push({ ...iphone, tidy: true });
    expect(sent.map(({ url }) => new URL(url).host)).toEqual(['api.sandbox.push.apple.com', 'api.push.apple.com', 'api.push.apple.com']);
    expect(sent.map(({ headers }) => [headers.get('apns-push-type'), headers.get('apns-priority')])).toEqual([['alert', '5'], ['alert', '5'], ['background', '5']]);
    const [quiet, tidy, bare] = sent.map(({ body }) => JSON.parse(body).aps);
    expect([quiet['interruption-level'], 'sound' in quiet, 'badge' in quiet]).toEqual(['passive', false, false]);
    expect([tidy, bare]).toEqual([{ badge: 0, 'content-available': 1 }, { 'content-available': 1 }]);
  });

  it('falls back to a phrase that every language has', () => {
    const folder = fileURLToPath(new URL('../../../packages/inbox/src/locales/', import.meta.url));
    const phrases = readdirSync(folder).map((name) => JSON.parse(readFileSync(folder + name, 'utf8'))['notify.other']);
    console.log(`Found the phrase in ${phrases.filter(Boolean).length} of ${phrases.length} languages`);
    expect(phrases.length).toBe(19);
    expect(phrases.every((phrase) => typeof phrase === 'string' && phrase.length > 3 && !phrase.includes('{{'))).toBe(true);
  });

  it('is asked for with one signature for all rooms, renewed after 40 minutes', async () => {
    const [mine, other] = [await house(), await house()];
    await Promise.all([mine.push(iphone), mine.push(iphone), other.push(iphone)]);
    await mine.time(39 * MINUTE);
    await mine.push(iphone);
    expect(new Set(sent.map(({ headers }) => headers.get('authorization'))).size).toBe(1);
    await mine.time(MINUTE);
    await mine.push(iphone);
    expect(sent).toHaveLength(5);
    expect(sent[4]!.headers.get('authorization')).not.toBe(sent[0]!.headers.get('authorization'));
  });
});

describe('an Android phone', () => {
  it('gets data its own app has to open, and nothing that Android would draw', async () => {
    const mine = await house();
    expect(await mine.push({ ...android, badge: 3 })).toEqual({ to: 'sent' });
    await mine.push({ ...android, sound: false, loud: false });
    await mine.push({ ...android, sound: false, loud: false, tidy: true });
    const [{ url, headers, body }] = notices() as [Sent];
    expect(url).toBe('https://fcm.googleapis.com/v1/projects/example-project/messages:send');
    expect(headers.get('authorization')).toBe('Bearer access-1');
    expect(JSON.parse(body)).toEqual({ message: {
      token: phone, android: { priority: 'HIGH', ttl: '600s' },
      data: { kid, c, thread: 'thread-hash', same: 'same-hash', badge: '3', sound: '1', loud: '1' },
    } });
    const [, quiet, tidy] = notices().map((one) => JSON.parse(one.body).message);
    expect([quiet.data, quiet.android.priority]).toEqual([{ kid, c, thread: 'thread-hash', same: 'same-hash' }, 'HIGH']);
    expect([tidy.data.tidy, tidy.android.priority]).toEqual(['1', 'NORMAL']);
    expect(log.filter((word) => word === 'android.sent')).toHaveLength(3);
  });

  it('is reached with access that one signed statement gave for everybody', async () => {
    const houses = await Promise.all(Array.from({ length: 12 }, () => house()));
    const results = await Promise.all(houses.flatMap((one) => [one.push(android), one.push(android)]));
    expect(results).toEqual(Array(24).fill({ to: 'sent' }));
    expect([signIns().length, notices().length]).toEqual([1, 24]);
    const { url, headers, body } = signIns()[0]!;
    expect([url, headers.get('content-type')]).toEqual(['https://oauth2.googleapis.com/token', null]);
    const form = new URLSearchParams(body);
    expect(form.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer');
    const iat = Date.now() / 1000;
    expect(readJwt(form.get('assertion')!, google.publicKey)).toEqual({ head: { alg: 'RS256', typ: 'JWT' }, claims: {
      iss: 'push@example.com', scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: 'https://oauth2.googleapis.com/token', iat, exp: iat + 3600,
    } });
    const [mine] = houses as [House];
    await mine.time(55 * MINUTE - SECOND);
    await mine.push(android);
    expect(signIns()).toHaveLength(1);
    await mine.time(SECOND);
    await mine.push(android);
    expect(signIns()).toHaveLength(2);
    expect(notices().at(-1)!.headers.get('authorization')).toBe('Bearer access-2');
  });

  it('waits when Google does not sign the relay in, and no room asks again meanwhile', async () => {
    const [mine, other] = [await house(), await house()];
    const cases: [Reply, result: { to: string; after?: number }, seconds: number][] = [
      [{ status: 503, headers: { 'retry-after': '9' } }, { to: 'retry', after: 9 }, 9],
      [{ status: 429, headers: { 'retry-after': '86400' } }, { to: 'retry', after: 600 }, 600],
      [{ status: 429, headers: { 'retry-after': '0' } }, { to: 'retry', after: 10 }, 10],
      [new Error('no network'), { to: 'retry', after: 10 }, 10],
      [{ status: 200, body: {} }, { to: 'retry', after: 10 }, 10],
      [{ status: 200, cut: true }, { to: 'retry', after: 10 }, 10],
      [{ status: 400, body: { error: 'invalid_grant' } }, { to: 'refused' }, 60],
    ];
    for (const [reply, result, seconds] of cases) {
      sent = [];
      replies = [reply];
      expect([reply, await Promise.all([mine.push(android), other.push(android)])]).toEqual([reply, [result, result]]);
      await mine.time((seconds - 1) * SECOND);
      // Also not after the object slept.
      const signer = objects.get('android')!;
      signer.object = new Signer(signer.state as never, env as never);
      expect(await other.push(android)).toEqual({ ...result, ...(result.after ? { after: 1 } : {}) });
      expect([reply, signIns().length, notices().length]).toEqual([reply, 1, 0]);
      expect(log.at(-1)).toBe(result.to === 'retry' ? 'android.retry' : 'android.denied');
      await mine.time(SECOND);
    }
    console.log(`Checked ${cases.length} failed sign-ins`);
    expect([await mine.push(android), signIns().length]).toEqual([{ to: 'sent' }, 2]);
  });
});

describe('the answer of Apple and Google', () => {
  it('becomes one of four words', async () => {
    const cases: [object, Reply, object, string][] = [
      [iphone, { status: 410, body: { reason: 'Unregistered', timestamp: 1 } }, { to: 'gone' }, 'ios.gone'],
      [iphone, { status: 400, body: { reason: 'BadDeviceToken' } }, { to: 'gone' }, 'ios.gone'],
      [iphone, { status: 400, body: { reason: 'DeviceTokenNotForTopic' } }, { to: 'gone' }, 'ios.gone'],
      [iphone, { status: 413, body: { reason: 'PayloadTooLarge' } }, { to: 'refused' }, 'ios.refused'],
      [iphone, { status: 429, body: { reason: 'TooManyRequests' }, headers: { 'retry-after': '30' } }, { to: 'retry', after: 30 }, 'ios.retry'],
      [iphone, { status: 503, headers: { 'retry-after': new Date(Date.now() + 90 * SECOND).toUTCString() } }, { to: 'retry', after: 90 }, 'ios.retry'],
      [iphone, { status: 500 }, { to: 'retry' }, 'ios.retry'],
      [iphone, { status: 400, headers: { 'retry-after': '5' } }, { to: 'refused' }, 'ios.refused'],
      [iphone, new Error(`${token} was not reached`), { to: 'retry' }, 'ios.retry'],
      [android, { status: 404, body: error('UNREGISTERED') }, { to: 'gone' }, 'android.gone'],
      [android, { status: 403, body: error('SENDER_ID_MISMATCH') }, { to: 'gone' }, 'android.gone'],
      [android, { status: 404, body: { error: { status: 'NOT_FOUND' } } }, { to: 'refused' }, 'android.refused'],
      [android, { status: 400, body: error('INVALID_ARGUMENT') }, { to: 'refused' }, 'android.refused'],
      [android, { status: 400, body: { error: { details: [null, 7] } } }, { to: 'refused' }, 'android.refused'],
      [android, { status: 429, body: error('QUOTA_EXCEEDED'), headers: { 'retry-after': 'soon' } }, { to: 'retry' }, 'android.retry'],
      [android, { status: 503, body: error('UNAVAILABLE'), headers: { 'retry-after': '7' } }, { to: 'retry', after: 7 }, 'android.retry'],
      // The status is enough: a second one would come twice, or go to a phone that is gone.
      [android, { status: 200, cut: true }, { to: 'sent' }, 'android.sent'],
      [iphone, { status: 200, cut: true }, { to: 'sent' }, 'ios.sent'],
      [iphone, { status: 410, cut: true }, { to: 'gone' }, 'ios.gone'],
      [iphone, { status: 503, cut: true, headers: { 'retry-after': '7' } }, { to: 'retry', after: 7 }, 'ios.retry'],
    ];
    const mine = await house();
    await mine.push(android);
    for (const [notice, reply, result, word] of cases) {
      const before = sent.length;
      replies = [reply];
      // Whatever the answer, the relay itself asks once and leaves another try to the computer.
      expect([reply, await mine.push(notice), log.at(-1), sent.length - before]).toEqual([reply, result, word, 1]);
    }
    console.log(`Checked ${cases.length} answers`);
  });

  it('that the access has run out renews it once for everybody, and only then sends again', async () => {
    const mine = await house();
    await Promise.all([mine.push(android), mine.push(iphone)]);
    await mine.time(21 * MINUTE);
    expired = new Set(notices().map(({ headers }) => headers.get('authorization')!));
    expect(expired.size).toBe(2);
    for (const notice of [android, iphone]) {
      sent = [];
      expect(await Promise.all(Array.from({ length: 5 }, () => mine.push(notice)))).toEqual(Array(5).fill({ to: 'sent' }));
      const shown = notices().map(({ headers }) => headers.get('authorization')!);
      // Each was turned down once and then went through with the one new access.
      expect([shown.length, shown.filter((access) => expired.has(access)).length, new Set(shown).size]).toEqual([10, 5, 2]);
      expect(signIns()).toHaveLength(notice === android ? 1 : 0);
    }
  });

  it('that the relay is not known is its own fault: the phone is kept, and nobody asks again and again', async () => {
    const mine = await house();
    const denied = { status: 403, body: { reason: 'InvalidProviderToken' } };
    replies = [denied];
    expect(await mine.push(iphone)).toEqual({ to: 'refused' });
    // Apple minds a new signature within 20 minutes, and the same one would not do better.
    expect(sent).toHaveLength(1);
    await mine.time(20 * MINUTE);
    replies = [denied, denied];
    expect(await mine.push(iphone)).toEqual({ to: 'refused' });
    expect(sent).toHaveLength(3);
    expect(log.filter((word) => word === 'ios.denied')).toHaveLength(2);
  });

  it('may never come: a second try takes the place of the first', async () => {
    const mine = await house();
    replies = [new DOMException('late', 'TimeoutError')];
    expect([await mine.push(iphone), await mine.push(iphone)]).toEqual([{ to: 'retry' }, { to: 'sent' }]);
    expect(sent.map(({ headers }) => headers.get('apns-collapse-id'))).toEqual(['same-hash', 'same-hash']);
    const { same: _, ...without } = iphone;
    expect(await mine.push(without)).toEqual({ to: 'refused' });
    expect(sent).toHaveLength(2);
  });
});

describe('a notification', () => {
  it('has to be whole, and nothing of a wrong one goes out', async () => {
    const wrong: object[] = [
      { env: 'prod' }, { env: undefined }, { env: 'PRODUCTION' }, { platform: 'web' }, { platform: undefined }, { platform: 'android' },
      { token: '../../secret' }, { token: token.toUpperCase() }, { token: token.slice(2) }, { token: `${token}?x=1` }, { token: 'ab'.repeat(101) }, { token: [token] },
      { kid: 'short' }, { kid: undefined }, { c: 'What it says' }, { c: '' }, { c: undefined }, { c: 'A'.repeat(NOTICE_CHARS + 1) },
      { thread: 'a conversation' }, { thread: undefined }, { same: 'x'.repeat(65) }, { same: '' }, { keep: 0 }, { keep: '600' }, { keep: 2_419_201 }, { keep: 1.5 },
      { sound: 1 }, { loud: undefined }, { tidy: 'yes' }, { badge: -1 }, { badge: '3' },
    ];
    const mine = await house();
    for (const change of wrong) expect([change, await mine.push({ ...iphone, ...change })]).toEqual([change, { to: 'refused' }]);
    for (const change of [{ token }, { token: `${phone} ` }, { token: 'a'.repeat(401) }]) expect(await mine.push({ ...android, ...change })).toEqual({ to: 'refused' });
    for (const nothing of [undefined, null, 'text', 7, []]) expect(await mine.push(nothing)).toEqual({ to: 'refused' });
    console.log(`Refused ${wrong.length + 8} notifications`);
    expect([sent, new Set(log.slice(-wrong.length))]).toEqual([[], new Set(['push.bad'])]);
    expect(await mine.push({ ...iphone, more: 'from a newer computer' })).toEqual({ to: 'sent' });
  });

  it('fits at Apple and at Google however long it may be', async () => {
    const long = {
      badge: Number.MAX_SAFE_INTEGER, thread: 'x'.repeat(64), same: 'x'.repeat(64), keep: 2_419_200, c: 'A'.repeat(NOTICE_CHARS),
    };
    const mine = await house();
    await mine.push({ ...iphone, ...long, loud: false });
    await mine.push({ ...android, ...long, tidy: true });
    const { data } = JSON.parse(notices()[1]!.body).message as { data: Record<string, string> };
    const sizes = [notices()[0]!.body.length, Object.entries(data).flat().join('').length];
    console.log(`The largest take ${sizes[0]} bytes at Apple and ${sizes[1]} at Google`);
    expect(sizes[0]).toBeLessThanOrEqual(4096);
    expect(sizes[1]).toBeLessThanOrEqual(4000);
    expect(Math.min(...sizes as [number, number])).toBeGreaterThan(NOTICE_CHARS);
  });
});

describe('who may send', () => {
  it('is only a computer that proved its room, for a key it named', async () => {
    const mine = new House();
    const stranger = await mine.dial('computer');
    await mine.say({ t: 'push', n: 1, p: iphone }, stranger);
    expect([stranger.closed, stranger.said.map(({ t }) => t)]).toEqual([4001, ['who']]);
    await mine.computer(null as never);
    expect(await mine.push(iphone)).toEqual({ to: 'retry' });
    const device = await mine.dial('device');
    await mine.say({ t: 'push', n: 1, p: iphone }, device);
    expect(device.said).toEqual([{ t: 'here' }]);
    await mine.say({ t: 'keys', kids: [randomBytes(8).toString('base64url')] });
    expect(await mine.push(iphone)).toEqual({ to: 'refused' });
    expect(sent).toEqual([]);
    expect(log.filter((word) => word.startsWith('push.'))).toEqual(['push.early', 'push.bad']);
    await mine.say({ t: 'keys', kids: [kid] });
    expect(await mine.push(iphone)).toEqual({ to: 'sent' });
    // The phone was removed, and with it its key.
    await mine.say({ t: 'keys', kids: [] });
    expect(await mine.push(iphone)).toEqual({ to: 'refused' });
    expect(sent).toHaveLength(1);
  });

  it('has 60 at once and then one every 6 s, through sleep and new connections', async () => {
    const mine = await house();
    const other = () => ({ ...iphone, token: randomBytes(32).toString('hex') });
    for (let i = 0; i < 30; i++) await mine.push(other());
    await mine.wake().computer();
    for (let i = 0; i < 30; i++) expect(await mine.push(other())).toEqual({ to: 'sent' });
    expect([await mine.push(other()), log.at(-1)]).toEqual([{ to: 'retry', after: 6 }, 'push.limited']);
    await mine.wake().computer();
    expect(await mine.push(other())).toEqual({ to: 'retry', after: 6 });
    await mine.time(6 * SECOND);
    expect([await mine.push(other()), await mine.push(other())]).toEqual([{ to: 'sent' }, { to: 'retry', after: 6 }]);
    expect(sent).toHaveLength(61);
  });

  it('cannot reach one phone more than 30 times a minute, from however many rooms', async () => {
    const houses = [await house(), await house()] as const;
    for (let i = 0; i < 30; i++) expect(await houses[i % 2]!.push(iphone)).toEqual({ to: 'sent' });
    expect(await houses[0].push(iphone)).toEqual({ to: 'retry', after: 60 });
    expect([await houses[1].push(iphone), log.at(-1), sent.length]).toEqual([{ to: 'retry', after: 60 }, 'push.limited', 30]);
    expect(await houses[1].push({ ...iphone, token: randomBytes(32).toString('hex') })).toEqual({ to: 'sent' });
  });
});

describe('a relay', () => {
  it('without the secrets of a platform offers none and asks nobody', async () => {
    const offered = async (changed: object) => {
      Object.assign(env, SECRETS, changed);
      const mine = await house();
      const results = [await mine.push(iphone), await mine.push(android)].map((result) => (result as { to: string }).to);
      return [mine.socket.said[1], ...results];
    };
    const ok = (ios: boolean, android: boolean, sandbox = ios) => ({ t: 'ok', push: { ios, sandbox, android } });
    expect(await offered({})).toEqual([ok(true, true), 'sent', 'sent']);
    for (const missing of ['APNS_TEAM', 'APNS_TOPIC']) expect(await offered({ [missing]: undefined })).toEqual([ok(false, true), 'refused', 'sent']);
    for (const missing of ['APNS_KEY', 'APNS_KEY_ID']) expect(await offered({ [missing]: undefined })).toEqual([ok(false, true, true), 'refused', 'sent']);
    for (const missing of ['APNS_SANDBOX_KEY', 'APNS_SANDBOX_KEY_ID']) expect(await offered({ [missing]: undefined })).toEqual([ok(true, true, false), 'sent', 'sent']);
    sent = [];
    for (const account of [undefined, '', '{', '{}', JSON.stringify({ ...ACCOUNT, private_key: '' })]) {
      expect(await offered({ FCM_SERVICE_ACCOUNT: account })).toEqual([ok(true, false), 'sent', 'refused']);
    }
    expect(sent.every(({ url }) => url.startsWith('https://api.push.apple.com/'))).toBe(true);
  });

  it('signs for each of the two hosts of Apple with a key of its own, and offers one without the other', async () => {
    const mine = await house();
    const test = { ...iphone, env: 'sandbox' };
    expect([await mine.push(iphone), await mine.push(test)]).toEqual([{ to: 'sent' }, { to: 'sent' }]);
    const kids = sent.map(({ headers, url }) => {
      const isTest = url.startsWith('https://api.sandbox.push.apple.com/');
      return (readJwt(headers.get('authorization')!.slice(7), isTest ? appleTest.publicKey : apple.publicKey).head as { kid: string }).kid;
    });
    expect(kids).toEqual(['KEYID', 'TESTID']);
    env.APNS_SANDBOX_KEY = undefined;
    expect([await mine.push(iphone), await mine.push(test), sent.length]).toEqual([{ to: 'sent' }, { to: 'refused' }, 3]);
    Object.assign(env, SECRETS, { APNS_KEY_ID: undefined });
    expect([await mine.push(iphone), await mine.push(test), sent.length]).toEqual([{ to: 'refused' }, { to: 'sent' }, 4]);
  });

  it('with an unusable key says so without a word of it', async () => {
    Object.assign(env, { APNS_KEY: 'no key', FCM_SERVICE_ACCOUNT: JSON.stringify({ ...ACCOUNT, private_key: pem(apple.privateKey) }) });
    const mine = await house();
    expect([await mine.push(iphone), await mine.push(android)]).toEqual([{ to: 'refused' }, { to: 'refused' }]);
    expect([sent, log.slice(-2)]).toEqual([[], ['ios.denied', 'android.denied']]);
    // The right ones count at once.
    Object.assign(env, SECRETS);
    expect([await mine.push(iphone), await mine.push(android)]).toEqual([{ to: 'sent' }, { to: 'sent' }]);
  });

  it('takes a new key at once, and one of its own objects that fails for a bad moment', async () => {
    const mine = await house();
    await mine.push(iphone);
    env.APNS_KEY_ID = 'OTHER';
    await mine.push(iphone);
    const kids = sent.map(({ headers }) => (readJwt(headers.get('authorization')!.slice(7), apple.publicKey).head as { kid: string }).kid);
    expect(kids).toEqual(['KEYID', 'OTHER']);
    env.SIGNER = { getByName: () => { throw new Error(token); } };
    expect([await mine.push(iphone), log.at(-1), mine.socket.closed]).toEqual([{ to: 'retry' }, 'failed', undefined]);
  });

  it('turns to a test only when it was dialled on loopback', async () => {
    Object.assign(env, { APNS_HOST: 'http://127.0.0.1:1', FCM_HOST: 'http://127.0.0.1:2', OAUTH_HOST: 'http://127.0.0.1:3' });
    const hosts = async (host: string) => {
      [sent, objects] = [[], new Map()];
      const mine = await house(host);
      await mine.push(iphone);
      await mine.wake().push(android);
      return sent.map(({ url }) => new URL(url).host);
    };
    const [tests, real] = [['127.0.0.1:1', '127.0.0.1:3', '127.0.0.1:2'], ['api.push.apple.com', 'oauth2.googleapis.com', 'fcm.googleapis.com']];
    for (const host of ['127.0.0.1:8787', 'localhost:8787', '[::1]:8787', '127.0.0.1']) expect([host, await hosts(host)]).toEqual([host, tests]);
    for (const host of [HOST, 'localhost.example.com', '127.0.0.1.example.com', '10.0.0.1:8787']) expect([host, await hosts(host)]).toEqual([host, real]);
  });

  it('keeps no token, key id or text anywhere', async () => {
    const mine = await house();
    await Promise.all([mine.push(iphone), mine.push(android)]);
    replies = [{ status: 410 }, { status: 404, body: error('UNREGISTERED') }];
    await Promise.all([mine.push(iphone), mine.push(android)]);
    const kept = JSON.stringify([[...mine.state.values], log, ...[...objects].map(([name, { state }]) => [name, [...state.values]])]);
    console.log(`Looked through ${kept.length} characters in ${objects.size + 1} objects`);
    expect(objects.size).toBeGreaterThan(4);
    const hashes = [token, phone].flatMap((one) => ['hex', 'base64url'].map((form) => createHash('sha256').update(one).digest(form as 'hex')));
    for (const secret of [token, phone, kid, c, mine.identity.room, 'same-hash', 'thread-hash', ...hashes]) expect(kept).not.toContain(secret);
    // Two numbers: when its computer was last there, and what it may still send.
    expect([...mine.state.values.keys()].sort()).toEqual(['pushes', 'used']);
    expect(mine.state.values.get('pushes')).toEqual({ left: 56, at: Date.now() });
  });
});

it('a notification is read into fields of its own', () => {
  expect(readNotice({ ...iphone, more: 1 })).toEqual({ ...iphone, tidy: false });
  expect(readNotice({ ...android, env: 'sandbox', badge: 0, tidy: true })).toEqual({ ...android, badge: 0, tidy: true });
});
