import { expect, it } from 'vitest';
import { isToken, rangeOf, turnedAway, type Head } from './loopback-policy';

const token = 'a'.repeat(64);
const at = { port: 4417, token };
const good = { host: '127.0.0.1:4417', 'x-clawket': token };
const json = { ...good, 'content-type': 'application/json' };

it('turns away whatever a web page could send, whether it knows the token or not', () => {
  const cases: [number, string, Head['headers']][] = [
    // Another name that leads here, and other ways to write this address.
    ...['evil.example', 'evil.example:4417', 'localhost:4417', '127.0.0.1', '127.0.0.1:4418', '127.0.0.1:04417', '[::1]:4417', '127.0.0.1:4417.', '127.1:4417', '']
      .map((host): [number, string, Head['headers']] => [421, 'GET', { ...good, host }]),
    [421, 'GET', { 'x-clawket': token }],
    ...['http://127.0.0.1:4417', 'https://web.clawket.ai', 'clawket-app://ui', 'null', ''].map((origin): [number, string, Head['headers']] => [403, 'GET', { ...good, origin }]),
    [403, 'POST', { ...json, origin: 'http://127.0.0.1:4417' }],
    [403, 'OPTIONS', { ...good, origin: 'https://a.b' }],
    [405, 'OPTIONS', good], [405, 'PUT', good], [405, 'DELETE', good], [405, 'HEAD', good], [405, 'CONNECT', good], [405, 'TRACE', good],
    [401, 'GET', { host: good.host }], [401, 'GET', { ...good, 'x-clawket': '' }], [401, 'GET', { ...good, 'x-clawket': 'a'.repeat(63) }],
    [401, 'GET', { ...good, 'x-clawket': `${'a'.repeat(63)}b` }], [401, 'GET', { ...good, 'x-clawket': [token, token] }],
    [401, 'GET', { host: good.host, authorization: `Bearer ${token}`, cookie: `x-clawket=${token}` }],
    ...['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data', 'application/jsonx', 'text/plain; application/json', '']
      .map((type): [number, string, Head['headers']] => [415, 'POST', { ...json, 'content-type': type }]),
    [415, 'POST', good],
  ];
  for (const [status, method, headers] of cases) expect(turnedAway({ method, headers }, at), `${method} ${JSON.stringify(headers)}`).toBe(status);
  for (const type of ['application/json', 'application/json; charset=utf-8', 'Application/JSON']) expect(turnedAway({ method: 'POST', headers: { ...json, 'content-type': type } }, at)).toBeUndefined();
  expect(turnedAway({ method: 'GET', headers: good }, at)).toBeUndefined();
  console.log(`${cases.length} requests turned away`);
});

it('compares a token without looking at how much of it is right', () => {
  expect([isToken(token, token), isToken('', token), isToken(undefined, token), isToken([token], token), isToken(`${token}a`, token)]).toEqual([true, false, false, false, false]);
});

it('knows one range, and takes everything else for the whole file', () => {
  expect(rangeOf('bytes=0-9')).toEqual({ from: 0, to: 9 });
  expect(rangeOf('bytes=5-')).toEqual({ from: 5 });
  expect(rangeOf('bytes=-5')).toEqual({ last: 5 });
  for (const none of [undefined, '', 'bytes=-', 'bytes=9-0', 'bytes=0-1,4-5', 'bytes=a-b', 'items=0-1', 'bytes=0x1-9', 'bytes=1e3-', `bytes=${'9'.repeat(20)}-`]) expect(rangeOf(none), none).toBeUndefined();
});
