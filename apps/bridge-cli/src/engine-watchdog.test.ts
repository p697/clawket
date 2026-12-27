import { afterEach, expect, it, vi } from 'vitest';
import { superviseEngine } from './engine-watchdog.js';

afterEach(() => { vi.useRealTimers(); });

it('backs off repeated failures, forgets them after five healthy minutes and stops scheduling on exit', async () => {
  vi.useFakeTimers();
  const check = vi.fn<() => Promise<boolean>>(async () => { throw new Error('private'); });
  const log = vi.fn();
  const stop = superviseEngine(check, log);
  for (const seconds of [1, 2, 4, 8, 16, 32, 60, 60]) {
    await vi.advanceTimersByTimeAsync(0);
    expect(log).toHaveBeenLastCalledWith('Clawket engine unavailable. Retrying in ' + seconds + 's.');
    await vi.advanceTimersByTimeAsync(seconds * 1000);
  }
  check.mockResolvedValue(true);
  await vi.advanceTimersByTimeAsync(360_000);
  check.mockRejectedValue(new Error('still private'));
  await vi.advanceTimersByTimeAsync(30_000);
  expect(log).toHaveBeenLastCalledWith('Clawket engine unavailable. Retrying in 1s.');
  stop();
  expect(vi.getTimerCount()).toBe(0);
});

it('does not overlap a slow start or keep a stopped service alive', async () => {
  vi.useFakeTimers();
  let finish = () => {};
  const check = vi.fn(() => new Promise<boolean>(resolve => { finish = () => resolve(false); }));
  const stop = superviseEngine(check, vi.fn());
  await vi.advanceTimersByTimeAsync(180_000);
  expect(check).toHaveBeenCalledTimes(1);
  stop();
  finish();
  await vi.advanceTimersByTimeAsync(1);
  expect(vi.getTimerCount()).toBe(0);
});
