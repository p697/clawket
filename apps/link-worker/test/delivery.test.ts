import { generateKeyPairSync, randomBytes, verify, type KeyObject } from 'node:crypto';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { address, Identity, Line, startRelay } from './relay';

/**
 * Notifications on the real runtime: its signatures, its requests and its Durable Objects, against
 * an Apple and a Google of our own. Everything that takes time or goes wrong is in `push.test.ts`.
 */
interface Asked {
  path: string;
  headers: IncomingHttpHeaders;
  body: string;
}

const apple = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const google = generateKeyPairSync('rsa', { modulusLength: 2048 });
const access = randomBytes(40).toString('base64url');
const dead = 'dead'.repeat(16);
const silent = 'cafe'.repeat(16);
const torn = 'beef'.repeat(16);

const servers: Server[] = [];
/** Everything that Cloudflare must never store. */
const secrets = new Set<string>([access]);
let relay: Awaited<ReturnType<typeof startRelay>>;
let atApple: Asked[];
let atGoogle: Asked[];
let atSignIn: Asked[];

/** A server that remembers what it was asked. Without an answer it leaves the caller waiting, without a body it hangs up after the status. */
async function serve(answer: (asked: Asked) => [status: number, body?: object] | undefined): Promise<{ url: string; asked: Asked[] }> {
  const asked: Asked[] = [];
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (part) => (body += part)).on('end', () => {
      const one = { path: request.url!, headers: request.headers, body };
      asked.push(one);
      const [status, said] = answer(one) ?? [];
      if (status && !said) response.writeHead(status, { 'content-length': 9 }).write('{', () => request.socket.destroy());
      else if (status) response.writeHead(status, { 'content-type': 'application/json' }).end(status === 200 && !Object.keys(said!).length ? '' : JSON.stringify(said));
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, asked };
}

/** On one line, as the file that passes it to Wrangler has one line for each value. */
const pem = (key: KeyObject): string => key.export({ type: 'pkcs8', format: 'pem' }).toString();
const isSigned = (jwt: string, key: KeyObject): boolean => {
  const at = jwt.lastIndexOf('.');
  const how = key.asymmetricKeyType === 'ec' ? { key, dsaEncoding: 'ieee-p1363' as const } : key;
  return verify('sha256', Buffer.from(jwt.slice(0, at)), how, Buffer.from(jwt.slice(at + 1), 'base64url'));
};

beforeAll(async () => {
  const [forApple, forGoogle, forSignIn] = await Promise.all([
    serve(({ path }) => (path.includes(silent) ? undefined : path.includes(torn) ? [200] : path.includes(dead) ? [410, { reason: 'Unregistered' }] : [200, {}])),
    serve(() => [200, { name: 'projects/example-project/messages/1' }]),
    serve(() => [200, { access_token: access, expires_in: 3599, token_type: 'Bearer' }]),
  ]);
  [atApple, atGoogle, atSignIn] = [forApple.asked, forGoogle.asked, forSignIn.asked];
  const keys = { apple: pem(apple.privateKey).replaceAll('\n', ''), google: pem(google.privateKey) };
  for (const key of Object.values(keys)) for (const line of key.split(/\n|-----/)) if (line.length > 40) secrets.add(line);
  relay = await startRelay({
    APNS_KEY: keys.apple, APNS_KEY_ID: 'KEYID', APNS_TEAM: 'TEAMID', APNS_TOPIC: 'com.example.app',
    FCM_SERVICE_ACCOUNT: JSON.stringify({ project_id: 'example-project', client_email: 'push@example.com', private_key: keys.google }),
    APNS_HOST: forApple.url, FCM_HOST: forGoogle.url, OAUTH_HOST: forSignIn.url,
  });
});
afterAll(async () => {
  await relay?.stop();
  for (const server of servers) {
    server.close();
    server.closeAllConnections();
  }
});

async function connect(kid: string): Promise<Line> {
  const identity = new Identity();
  const computer = new Line(`${relay.url}/v1/computer/${identity.room}`, address());
  const { nonce } = await computer.word('who') as unknown as { nonce: string };
  computer.send(identity.proof(relay.host, nonce));
  expect((await computer.word('ok')).push).toEqual({ ios: true, sandbox: false, android: true });
  computer.send({ t: 'keys', kids: [kid] });
  secrets.add(identity.room).add(identity.key).add(kid);
  return computer;
}

const c = randomBytes(284).toString('base64url');
const token = randomBytes(32).toString('hex');
const phone = `${randomBytes(12).toString('base64url')}:${randomBytes(100).toString('base64url')}`;
for (const secret of [c, token, phone, dead, silent, torn]) secrets.add(secret);

it('reaches both kinds of phones, signed as Apple and Google want it', async () => {
  expect(await (await fetch(`${relay.url}/v1/health`)).json()).toEqual({ ok: true, v: 1, push: { ios: true, sandbox: false, android: true } });
  const [kid, second] = [randomBytes(8).toString('base64url'), randomBytes(8).toString('base64url')];
  const [mine, other] = [await connect(kid), await connect(second)];
  const base = { kid, c, badge: 2, sound: true, loud: true, thread: 'thread-hash', same: 'same-hash', keep: 600 };
  const iphone = { platform: 'ios', env: 'production', token, ...base };
  mine.send({ t: 'push', n: 1, p: iphone });
  mine.send({ t: 'push', n: 2, p: { platform: 'android', token: phone, ...base } });
  mine.send({ t: 'push', n: 3, p: { ...iphone, token: dead } });
  mine.send({ t: 'push', n: 4, p: { ...iphone, kid: second } });
  mine.send({ t: 'push', n: 5, p: { ...iphone, env: 'test' } });
  // The room goes on while Apple does not answer, and gives that one up after 10 s.
  mine.send({ t: 'push', n: 6, p: { ...iphone, token: silent } });
  mine.send({ t: 'push', n: 7, p: { ...iphone, token: torn } });
  other.send({ t: 'push', n: 1, p: { ...iphone, kid: second } });

  const heard = (line: Line, n: number) => line.until(`answer ${n}`, () => line.words.find((word) => word.t === 'pushed' && word.n === n), 15_000);
  const results = await Promise.all([1, 2, 3, 4, 5, 7].map(async (n) => (await heard(mine, n)).to));
  expect([...results, (await heard(other, 1)).to]).toEqual(['sent', 'sent', 'gone', 'refused', 'refused', 'sent', 'sent']);
  expect(mine.words.some(({ n }) => n === 6)).toBe(false);
  expect(await heard(mine, 6)).toEqual({ t: 'pushed', n: 6, to: 'retry' });
  // Three of mine, one of the other room, and one without an answer that nobody repeated.
  expect(atApple.map(({ path }) => path).sort()).toEqual([token, token, dead, silent, torn].map((one) => `/3/device/${one}`).sort());

  const { headers, body } = atApple.find(({ path, body: sent }) => path.endsWith(token) && sent.includes(kid))!;
  expect(JSON.parse(body)).toMatchObject({ kid, c, aps: { alert: { 'loc-key': 'notify.other' }, badge: 2 } });
  expect([headers['apns-topic'], headers['apns-collapse-id'], headers['apns-push-type']]).toEqual(['com.example.app', 'same-hash', 'alert']);
  const signatures = new Set(atApple.map((asked) => asked.headers.authorization!.replace(/^bearer /, '')));
  expect([signatures.size, isSigned([...signatures][0]!, apple.publicKey)]).toEqual([1, true]);
  secrets.add([...signatures][0]!);

  expect([atSignIn.length, atSignIn[0]!.path, atGoogle.length, atGoogle[0]!.path]).toEqual([1, '/token', 1, '/v1/projects/example-project/messages:send']);
  expect(atSignIn[0]!.headers['content-type']).toMatch(/^application\/x-www-form-urlencoded/);
  const assertion = new URLSearchParams(atSignIn[0]!.body).get('assertion')!;
  expect(isSigned(assertion, google.publicKey)).toBe(true);
  secrets.add(assertion);
  expect(atGoogle[0]!.headers.authorization).toBe(`Bearer ${access}`);
  expect(JSON.parse(atGoogle[0]!.body).message).toMatchObject({ token: phone, data: { kid, c, badge: '2' } });
}, 40_000);

it('writes down what became of them and nothing else', async () => {
  // What the relay prints can arrive after its answer.
  await vi.waitFor(() => expect(relay.output()).toContain('"ios.retry"'), 5_000);
  const written = relay.output();
  const words = [...written.matchAll(/^counted \{"indexes":\["([a-z.]+)"\],"blobs":\[.*\]\}$/gm)].map(([, word]) => word);
  console.log(`Checked ${words.length} counts against ${secrets.size} values`);
  expect(words.filter((word) => /^(ios|android|push)\./.test(word!)).sort()).toEqual([
    'android.sent', 'ios.gone', 'ios.retry', 'ios.sent', 'ios.sent', 'ios.sent', 'push.bad', 'push.bad',
  ]);
  expect(words).not.toContain('failed');
  expect(secrets.size).toBeGreaterThan(30);
  // Wrangler prints each request itself, and with it the room. The templates turn that off, see `relay.test.ts`.
  const own = written.split('\n').filter((line) => !/\[wrangler:info\] (GET|POST) \S+ \d{3}/.test(line)).join('\n');
  expect([...secrets].filter((secret) => own.includes(secret))).toEqual([]);
});
