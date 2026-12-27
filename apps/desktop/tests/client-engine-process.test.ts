import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { afterEach, expect, it, vi } from 'vitest';
import { engineProcess } from '../src/client/engine-process';

afterEach(() => { vi.useRealTimers(); });
function fixture() {
  vi.useFakeTimers();
  const child = () => Object.assign(new EventEmitter(), { connected: true, disconnect: vi.fn() });
  const launched: ReturnType<typeof child>[] = [];
  const allowed = vi.fn(() => true);
  const engine = engineProcess(() => {
    const process = child();
    launched.push(process);
    return process as unknown as ChildProcess;
  }, allowed);
  engine.start();
  return { engine, launched, allowed };
}

it('restarts a crashed owner with backoff and never loops on a broken installation', () => {
  const { engine, launched } = fixture();
  for (const [index, delay] of [350, 1500, 5000].entries()) {
    engine.start();
    launched[index]!.emit('message', 'owner');
    launched[index]!.emit('exit', 1, null);
    vi.advanceTimersByTime(delay - 1);
    expect(launched).toHaveLength(index + 1);
    vi.advanceTimersByTime(1);
  }
  launched[3]!.emit('message', 'owner');
  launched[3]!.emit('exit', null, 'SIGKILL');
  vi.runAllTimers();
  expect(launched).toHaveLength(4);
});

it('respects handover, disabled engines, exit, signals and a different owner', () => {
  for (const reason of ['handover', 'disabled', 'close', 'signal', 'another']) {
    const { engine, launched, allowed } = fixture();
    if (reason !== 'another') launched[0]!.emit('message', 'owner');
    launched[0]!.emit('exit', reason === 'handover' ? 0 : 1, reason === 'signal' ? 'SIGTERM' : null);
    if (reason === 'disabled') allowed.mockReturnValue(false);
    if (reason === 'close') engine.close();
    vi.runAllTimers();
    expect(launched).toHaveLength(1);
  }
});
