import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addressKey, Limiter, networkOf } from '../src/limiter';
import { FakeState, pass } from './fake';

const DAY = 86_400_000;
let state: FakeState;
let limiter: Limiter;
const alarm = () => limiter as unknown as { alarm(): Promise<void> };

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 25, 12) });
  state = new FakeState();
  limiter = new Limiter(state as never, {});
});
afterEach(() => vi.useRealTimers());

describe('a limiter', () => {
  it('counts to its limit, across restarts, and starts again when the time is over', async () => {
    const rule = { limit: 3, ms: 60_000 };
    expect([await limiter.take(rule), await limiter.take(rule), await limiter.take(rule)]).toEqual([true, true, true]);
    limiter = new Limiter(state as never, {});
    expect(await limiter.take(rule)).toBe(false);
    await pass(59_999, state, alarm);
    expect(await limiter.take(rule)).toBe(false);
    await pass(1, state, alarm);
    expect(await limiter.take(rule)).toBe(true);
  });

  it('leaves nothing behind', async () => {
    await limiter.take({ limit: 1, ms: 60_000 });
    expect(state.values.size).toBe(1);
    await pass(60_000, state, alarm);
    expect([state.exists, state.alarmAt]).toEqual([false, null]);
  });

  it('keeps a use that came in just before its alarm', async () => {
    const rule = { limit: 1, ms: 60_000 };
    await limiter.take(rule);
    vi.setSystemTime(Date.now() + 60_000);
    expect(await limiter.take(rule)).toBe(true);
    await limiter.alarm();
    expect(await limiter.take(rule)).toBe(false);
  });
});

describe('the name of an address', () => {
  it('is another one each day, and the salt of the day before is gone', async () => {
    const limits = { getByName: (name: string) => (expect(name).toBe('salt'), limiter) } as never;
    const [one, again, other] = [await addressKey(limits, '192.0.2.1'), await addressKey(limits, '192.0.2.1'), await addressKey(limits, '192.0.2.2')];
    expect(one).toBe(again);
    expect(one).not.toBe(other);
    expect(one).toMatch(/^[\w-]{43}$/);
    const salt = JSON.stringify(state.values.get('salt'));
    await pass(DAY / 2, state, alarm);
    expect(state.values.size).toBe(0);
    expect(await addressKey(limits, '192.0.2.1')).not.toBe(one);
    expect(JSON.stringify([...state.values])).not.toContain((JSON.parse(salt) as { salt: string }).salt);
  });

  it('is the same for all addresses one connection has', () => {
    const same: [string, string][] = [
      ['192.0.2.1', '192.0.2.1'], ['::ffff:192.0.2.1', '192.0.2.1'], ['', ''],
      ['2001:db8:1:2:3:4:5:6', '2001:db8:1:2'], ['2001:0DB8:0001:0002::1', '2001:db8:1:2'],
      ['2001:db8::1', '2001:db8:0:0'], ['::1', '0:0:0:0'], ['2001:db8:1::5:6:7:8', '2001:db8:1:0'],
    ];
    expect(same.map(([address]) => networkOf(address))).toEqual(same.map(([, network]) => network));
  });
});
