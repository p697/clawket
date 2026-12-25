import { expect, test } from 'vitest';
import { ADDRESSES } from '../src/limits';
import { farUrl, nearUrls, readNear, readReach } from '../src/routes';
import { ROOM } from './kit';

const OFFICIAL = 'https://link.clawket.ai';

test('addresses become the two kinds of URL, and a relay that is none becomes nothing', () => {
  const reach = { relay: 'https://mine.example:8443', near: [{ host: '10.0.0.1', port: 80 }, { host: 'fe80::1', port: 4417 }] };
  expect(nearUrls(reach)).toEqual(['ws://10.0.0.1:80/v1/link', 'ws://[fe80::1]:4417/v1/link']);
  expect(farUrl(reach, ROOM)).toBe(`wss://mine.example:8443/v1/device/${ROOM}`);
  const bad = ['', 'http://a.b', 'https://', 'https://a.b/', 'https://a.b/x', 'https://a.b?x', 'https://a.b#x', 'https://u:p@a.b', 'https://a.b:0', 'https://a.b:65536', 'https://A.b', 'HTTPS://a.b', ' https://a.b', 'https://a.b\n', 'wss://a.b'];
  for (const relay of bad) expect(farUrl({ relay, near: [] }, ROOM), JSON.stringify(relay)).toBeUndefined();
  console.info(`verified ${bad.length} addresses that are no relay`);
});

test('only private addresses are kept, each once, in one spelling, and four at most', () => {
  const junk = [null, 7, 'x', [], {}, { host: 7, port: 1 }, { host: '10.0.0.1' }, { host: '10.0.0.1', port: '80' }, { host: '10.0.0.1', port: 1.5 }, { host: '10.0.0.1', port: 0 }, { host: '10.0.0.1', port: 65_536 }];
  const elsewhere = ['8.8.8.8', '127.0.0.1', '0.0.0.0', '::1', '172.32.0.1', '100.128.0.1', '192.168.1.1.evil.example', '192.168.1.1@evil.example', '2001:db8::1', '::ffff:8.8.8.8', 'localhost', ''];
  expect(readNear([...junk, ...elsewhere.map((host) => ({ host, port: 80 }))])).toEqual([]);
  expect(readNear([{ host: 'FD00:0:0::1', port: 1 }, { host: 'fd00::1', port: 1, extra: 1 }])).toEqual([{ host: 'fd00::1', port: 1 }]);
  const many = Array.from({ length: ADDRESSES + 3 }, (_, index) => ({ host: `10.0.0.${index + 1}`, port: 80 }));
  expect(readNear(many.slice(0, ADDRESSES))).toHaveLength(ADDRESSES);
  expect(readNear(many)).toEqual(many.slice(0, ADDRESSES));
  console.info(`verified ${junk.length + elsewhere.length} addresses that are not kept`);
});

test('a relay changes only to the official one of this build, and back to the one of the invitation', () => {
  const mine = 'https://mine.example';
  const now = { relay: mine, near: [] };
  const allowed = [mine, OFFICIAL];
  expect(readReach({ relay: 'https://evil.example' }, now, allowed)).toBeUndefined();
  expect(readReach({ relay: OFFICIAL }, now, allowed)).toEqual({ relay: OFFICIAL, near: [] });
  expect(readReach({ relay: mine }, { ...now, relay: OFFICIAL }, allowed)).toEqual(now);
  expect(readReach({ relay: mine }, { ...now, relay: OFFICIAL }, [OFFICIAL, OFFICIAL])).toBeUndefined();
  // A build without an official relay takes no word for one.
  expect(readReach({ relay: '' }, now, [mine, ''])).toBeUndefined();
});
