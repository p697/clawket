import { vi } from 'vitest';

/** Runs `work` with a clock that is moved by hand, and lets files and processes answer in between. */
export async function hurried<T>(work: () => Promise<T>): Promise<T> {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  try {
    let isDone = false;
    const done = work().finally(() => { isDone = true; });
    done.catch(() => {});
    while (!isDone) {
      for (let n = 0; n < 5; n += 1) await new Promise((resolve) => setImmediate(resolve));
      await vi.advanceTimersByTimeAsync(50);
    }
    return await done;
  } finally {
    vi.useRealTimers();
  }
}
