import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { fork } from 'node:child_process';
import { processHost, type Job } from '../src/process-host';

vi.mock('node:child_process', () => ({ fork: vi.fn() }));

class Channel extends EventEmitter {
  connected = true;
  jobs: Job[] = [];
  send(job: Job) {
    this.jobs.push(job);
    if (job.type !== 'call') this.emit('message', { n: job.n, value: [] });
  }
  disconnect() {
    this.connected = false;
    this.emit('disconnect');
  }
}

describe('desktop host recovery', () => {
  let children: Channel[];
  beforeEach(() => {
    vi.useFakeTimers();
    children = [];
    vi.mocked(fork).mockImplementation(() => {
      const c = new Channel();
      children.push(c);
      return c as unknown as ReturnType<typeof fork>;
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.resetAllMocks();
  });
  it('retires once, ignores late events and reopens on inventory only after confirmed exit', async () => {
    const event = vi.fn(),
      lost = vi.fn();
    const host = processHost(event, lost);
    const first = children[0];
    const write = host.call('openclaw', 'chat.send', {});
    first.disconnect();
    await expect(write).rejects.toMatchObject({ code: 'disconnected' });
    vi.advanceTimersByTime(10000);
    await expect(host.inventory()).rejects.toThrow();
    first.emit('exit', 1);
    first.emit('close', 1);
    await expect(host.inventory()).rejects.toThrow();
    vi.advanceTimersByTime(1000);
    await expect(host.call('openclaw', 'chat.send', {})).rejects.toThrow();
    expect(children).toHaveLength(1);
    await Promise.all([host.inventory(), host.inventory()]);
    expect(children).toHaveLength(2);
    expect(children[1].jobs.map((j) => j.type)).toEqual(['inventory', 'inventory']);
    first.emit('message', { lost: 'openclaw' });
    first.emit('message', { event: {}, id: 'openclaw' });
    children[1].emit('message', { event: 'new', id: 'hermes' });
    expect(event).toHaveBeenCalledExactlyOnceWith('hermes', 'new');
    expect(lost).toHaveBeenCalledExactlyOnceWith();
    await host.close();
    children[1].emit('exit', 0);
    vi.advanceTimersByTime(50000);
    await expect(host.inventory()).rejects.toThrow();
    expect(lost).toHaveBeenCalledTimes(1);
    expect(children).toHaveLength(2);
  });
  it('backs off repeated early crashes and resets the delay after successful discovery', async () => {
    const host = processHost(vi.fn(), vi.fn());
    children[0].emit('close', 1);
    vi.advanceTimersByTime(1000);
    // The next channel exits before it can answer inventory.
    vi.mocked(fork).mockImplementationOnce(() => {
      const child = new Channel();
      child.send = () => child.emit('exit', 1);
      children.push(child);
      return child as unknown as ReturnType<typeof fork>;
    });
    await expect(host.inventory()).rejects.toThrow();
    vi.advanceTimersByTime(1001);
    await expect(host.inventory()).rejects.toThrow();
    expect(children).toHaveLength(2);
    vi.advanceTimersByTime(999);
    await host.inventory();
    children[2].emit('error', new Error());
    children[2].emit('exit', 1);
    vi.advanceTimersByTime(1000);
    await host.inventory();
    expect(children).toHaveLength(4);
    await host.close();
  });
});
