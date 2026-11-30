import { expect, it } from 'vitest';
import { reportStartupFailure, startupFailureText } from './agent-startup.js';

it('reduces a startup failure to one bounded line', () => {
  expect(startupFailureText(new Error('  Codex could not start.\n  Install Codex CLI.  '))).toBe('Codex could not start. Install Codex CLI.');
  expect(startupFailureText(new Error('x'.repeat(2000)))).toHaveLength(600);
  expect(startupFailureText('plain text')).toBe('plain text');
});

it('reports nothing for empty or non-error values', () => {
  expect(startupFailureText(new Error('   '))).toBeUndefined();
  expect(startupFailureText(undefined)).toBeUndefined();
  expect(startupFailureText({ message: 'not an Error' })).toBeUndefined();
});

it('sends the failure only from the connected detached child and waits a bounded time for the channel', async () => {
  const saved = ['send', 'connected'].map(key => [key, Object.getOwnPropertyDescriptor(process, key)] as const);
  const sent: unknown[] = [];
  try {
    Object.defineProperty(process, 'connected', { configurable: true, value: true });
    Object.defineProperty(process, 'send', { configurable: true, value: (message: unknown, done: () => void) => { sent.push(message); setTimeout(done, 5); return true; } });
    await reportStartupFailure('codex', ['pair', '--foreground'], new Error('Codex could not start.'));
    expect(sent).toEqual([{ type: 'codex.failed', text: 'Codex could not start.' }]);
    await reportStartupFailure('codex', ['pair'], new Error('not the detached child'));
    Object.defineProperty(process, 'send', { configurable: true, value: (message: unknown) => { sent.push(message); return true; } });
    const started = Date.now();
    await reportStartupFailure('codex', ['pair', '--foreground'], new Error('channel never confirms'), 20);
    expect(Date.now() - started).toBeLessThan(1000);
    Object.defineProperty(process, 'connected', { configurable: true, value: false });
    await reportStartupFailure('codex', ['pair', '--foreground'], new Error('ignored'));
    expect(sent).toHaveLength(2);
  } finally {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(process, key, descriptor);
      else delete (process as unknown as Record<string, unknown>)[key];
    }
  }
});
