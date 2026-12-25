import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const asked = vi.hoisted(() => ({ answers: [] as Array<(value: unknown) => void> }));
vi.mock('node:child_process', () => ({ execFile: (_command: string, _args: string[], _options: unknown, done: (error: Error | null, stdout: string) => void) => {
  asked.answers.push(value => value instanceof Error ? done(value, '') : done(null, JSON.stringify(value)));
} }));
import { ClaudeOwners, parseClaudeOwners } from './owners.js';

describe('Claude native ownership', () => {
  it('retains idle owners and unfamiliar statuses as owned', () => {
    expect(parseClaudeOwners([
      { sessionId: 'one', cwd: '/project', pid: 42, kind: 'interactive', status: 'idle' },
      { sessionId: 'two', cwd: '/project', kind: 'background', status: 'new-status' },
    ])).toEqual({ known: true, owners: [
      { sessionId: 'one', cwd: '/project', pid: 42, status: 'idle' },
      { sessionId: 'two', cwd: '/project', status: 'unknown' },
    ] });
  });
  it.each([null, {}, { agents: [] }, [{ pid: 42 }], [null], '[]'])('does not treat malformed native data as no owner', input => {
    expect(parseClaudeOwners(input)).toEqual({ known: false, owners: [] });
  });
  it('distinguishes a validated empty roster from unknown ownership', () => {
    expect(parseClaudeOwners([])).toEqual({ known: true, owners: [] });
  });
});

describe('An answer from files in place of the shown roster', () => {
  beforeEach(() => { asked.answers.length = 0; });
  it('serves everything that is only shown, while a start still asks Claude Code', async () => {
    const files = vi.fn(async () => ({ known: true as const, owners: [{ sessionId: 'one', cwd: '/project', status: 'idle' as const }] }));
    const owners = new ClaudeOwners('/fake/claude', undefined, files);
    expect(await owners.shared()).toEqual(await files()); expect(await owners.shownFor('one')).toEqual(await files());
    expect(files).toHaveBeenCalledTimes(4); expect(asked.answers).toHaveLength(0);
    const decision = owners.snapshot(); expect(asked.answers).toHaveLength(1); asked.answers[0]([]);
    expect(await decision).toEqual({ known: true, owners: [] });
    // What Claude Code said for that start does not replace the files.
    expect((await owners.shared()).owners).toHaveLength(1);
  });
  it('shows an answer that failed as unknown and does not ask Claude Code instead', async () => {
    const owners = new ClaudeOwners('/fake/claude', undefined, async () => { throw new Error('unreadable'); });
    expect(await owners.shared()).toEqual({ known: false, owners: [] }); expect(await owners.shownFor('one')).toEqual({ known: false, owners: [] });
    expect(asked.answers).toHaveLength(0);
  });
});

describe('How long a shown roster is reused', () => {
  const owner = { sessionId: 'one', cwd: '/project', pid: process.pid, status: 'busy' };
  const answer = (value: unknown) => asked.answers.at(-1)!(value);
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); asked.answers.length = 0; });
  afterEach(() => { vi.useRealTimers(); });
  const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

  it('answers lists from one read for twenty seconds, while a decision always asks', async () => {
    const owners = new ClaudeOwners('/fake/claude');
    const first = Promise.all([owners.shared(), owners.shared()]); answer([owner]); await first;
    later(19_999); expect(await owners.shared()).toMatchObject({ known: true, owners: [{ sessionId: 'one' }] });
    expect(asked.answers).toHaveLength(1);
    const decision = owners.snapshot(); expect(asked.answers).toHaveLength(2); answer([]); expect(await decision).toEqual({ known: true, owners: [] });
    // A decision's answer is the newest one lists can show.
    later(19_999); expect(await owners.shared()).toEqual({ known: true, owners: [] }); expect(asked.answers).toHaveLength(2);
    later(1); const next = owners.shared(); expect(asked.answers).toHaveLength(3); answer([]); await next;
  });
  it('keeps a failed read unknown and only for a few seconds', async () => {
    const owners = new ClaudeOwners('/fake/claude');
    const failed = owners.shared(); answer(new Error('failed')); expect(await failed).toEqual({ known: false, owners: [] });
    later(4_999); expect((await owners.shared()).known).toBe(false); expect(asked.answers).toHaveLength(1);
    later(1); const next = owners.shared(); expect(asked.answers).toHaveLength(2); answer([]); expect((await next).known).toBe(true);
  });
  it('does not keep an answer alive when the clock is set back', async () => {
    const owners = new ClaudeOwners('/fake/claude');
    const first = owners.shared(); answer([]); await first;
    later(-3_600_000); const next = owners.shared(); expect(asked.answers).toHaveLength(2); answer([]); await next;
  });
  it('does not show a read begun before this Bridge’s own process changed', async () => {
    const owners = new ClaudeOwners('/fake/claude');
    const before = owners.shared(); owners.forget();
    const after = owners.shared(); expect(asked.answers).toHaveLength(2);
    asked.answers[1]([]); asked.answers[0]([owner]);
    expect((await before).owners).toHaveLength(1); expect((await after).owners).toHaveLength(0);
    expect((await owners.shared()).owners).toHaveLength(0); expect(asked.answers).toHaveLength(2);
  });
  it('confirms what keeps the reader of a conversation out, unless its holder is still at work', async () => {
    const owners = new ClaudeOwners('/fake/claude');
    const listed = owners.shared(); answer([owner, { ...owner, sessionId: 'resting', status: 'idle' }]); await listed; later(1_000);
    await owners.shownFor('one'); await owners.shownFor('nobody'); expect(asked.answers).toHaveLength(1);
    const confirmed = owners.shownFor('resting'); await vi.waitFor(() => expect(asked.answers).toHaveLength(2)); answer([]);
    expect(await confirmed).toEqual({ known: true, owners: [] });
    later(20_000); const single = owners.shownFor('resting'); expect(asked.answers).toHaveLength(3); answer([{ ...owner, sessionId: 'resting', status: 'idle' }]);
    // A read begun for this very question is not repeated.
    expect((await single).owners).toHaveLength(1); expect(asked.answers).toHaveLength(3);
  });
  it.each([['a live process', process.pid], ['no process named', undefined]])(
    'asks again after ten seconds about a holder at work with %s, which may have moved on without exiting', async (_case, pid) => {
      const owners = new ClaudeOwners('/fake/claude');
      const listed = owners.shared(); answer([{ ...owner, pid }]); await listed;
      later(9_999); expect((await owners.shownFor('one')).owners).toHaveLength(1); expect(asked.answers).toHaveLength(1);
      later(1); const confirmed = owners.shownFor('one'); await vi.waitFor(() => expect(asked.answers).toHaveLength(2)); answer([{ ...owner, pid, sessionId: 'other' }]);
      expect((await confirmed).owners).toMatchObject([{ sessionId: 'other' }]);
      await owners.shownFor('one'); expect(asked.answers).toHaveLength(2);
    });
});
