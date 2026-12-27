import { expect, it } from 'vitest';
import { parseLinkJoin, parseLinkJoined, parseLinkOffer } from './link-upgrade';

const join = { v: 1, key: 'A'.repeat(43), name: 'Phone', kind: 'phone' };
const offer = { v: 1, key: join.key, name: '', room: 'a'.repeat(22), agent: 'openclaw', relay: 'https://relay.invalid', near: [{ host: '192.168.1.2', port: 42 }] };

it('reads version one only, leaving malformed and future offers to the old connection', () => {
  expect(parseLinkOffer(offer)).toEqual(offer);
  for (const row of [null, 4, [], {}, { v: 1 }, { ...offer, room: '' }, { ...offer, room: 'a' }, { ...offer, relay: '' },
    { ...offer, relay: 'http://relay.invalid' }, { ...offer, near: null }, { ...offer, near: Array(5).fill({}) },
    ...[null, {}, { host: 'a' }, ...[-1, 65536, 2.2].map(port => ({ host: 'a', port }))].map(p => ({ ...offer, near: [p] })),
    { ...offer, name: null }, { ...offer, agent: null }, { ...offer, agent: 'local-model' }]) expect(parseLinkOffer(row)).toBeUndefined();
});

it('takes only a phone key and name, never a claimed permission', () => {
  expect(parseLinkJoin({ ...join, write: true, scope: 'all' })).toEqual(join);
  for (const row of [null, {}, { ...join, key: 'x' }, { ...join, name: '' }, { ...join, name: 'x'.repeat(257) }, { ...join, kind: 'pc' }]) {
    expect(parseLinkJoin(row)).toBeUndefined();
  }
});

it('keeps narrow and read-only grants and fixed failures', () => {
  const joined = { ok: true, write: false, id: '1', scope: 'all' };
  for (const scope of ['all', [{ agent: 'pi', roots: ['/one'] }, { agent: 'hermes' }]]) {
    expect(parseLinkJoined({ ...joined, scope })).toEqual({ ...joined, scope });
  }
  expect(parseLinkJoined({ ok: false, reason: 'removed' })).toEqual({ ok: false, reason: 'removed' });
  for (const row of [null, {}, { ok: false }, { ok: false, reason: 'future' }, { ok: true }, { ...joined, write: 1 },
    ...[{}, [], [null], [{}], ...[{}, [], [4]].map(roots => [{ agent: 'a', roots }])].map(scope => ({ ...joined, scope }))]) {
    expect(parseLinkJoined(row)).toBeUndefined();
  }
});
