import AsyncStorage from '@react-native-async-storage/async-storage';

import { InboxMarks } from './inbox-marks';

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));

beforeEach(() => AsyncStorage.clear());

describe('the marks of the 4.0 inbox', () => {
  it('keeps what was put away for each connection, and takes it back', async () => {
    await Promise.all([InboxMarks.put('a', 'one', 10), InboxMarks.put('a', 'two', 20), InboxMarks.put('b', 'one', 30)]);
    expect(await InboxMarks.read('a')).toEqual({ one: 10, two: 20 });
    expect(await InboxMarks.put('a', 'one', undefined)).toEqual({ two: 20 });
    await InboxMarks.clearConnection('a');
    expect([await InboxMarks.read('a'), await InboxMarks.read('b')]).toEqual([{}, { one: 30 }]);
  });

  it('drops the oldest beyond 500', async () => {
    const put = Object.fromEntries(Array.from({ length: 500 }, (_, index) => [`k${index}`, index]));
    await AsyncStorage.setItem('clawket.inboxMarks.v1.a', JSON.stringify({ put }));
    const next = await InboxMarks.put('a', 'new', 1_000);
    expect([Object.keys(next).length, next.new, next.k0, next.k1]).toEqual([500, 1_000, undefined, 1]);
  });

  it('starts empty when its file cannot be read', async () => {
    for (const broken of ['{', '[]', '{"put":[1]}', '{"put":{"x":"1","y":null}}']) {
      await AsyncStorage.setItem('clawket.inboxMarks.v1.a', broken);
      expect(Object.values(await InboxMarks.read('a')).every((at) => typeof at === 'number')).toBe(true);
    }
  });

  it('remembers the first launch only once', async () => {
    expect([await InboxMarks.since(100), await InboxMarks.since(200)]).toEqual([100, 100]);
  });
});
