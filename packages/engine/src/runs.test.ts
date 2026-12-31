import type { Live } from '@clawket/inbox';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunUpdate } from './backend';
import { Runs } from './runs';

const KEY = 'codex:a';
type Heard = { type: RunUpdate['type'] } & Record<string, unknown>;

describe('a run', () => {
  let told: Live[];
  let runs: Runs;
  const hear = (...updates: Heard[]): Live => {
    for (const update of updates) runs.hear(KEY, { sessionKey: 'a', runId: 'r', ...update } as RunUpdate);
    return runs.get(KEY)!;
  };
  const text = (words: string, textMode?: 'delta'): Heard => ({ type: 'agent_message_chunk', text: words, ...(textMode ? { textMode } : {}) });
  const comment = (itemId: string, words: string): Heard => ({ type: 'agent_commentary_chunk', itemId, text: words });
  const tool = (toolCallId: string, more: object = {}): Heard => ({ type: 'tool_call', toolCallId, title: 'Bash', rawInput: { command: 'ls' }, status: 'running', ...more });

  beforeEach(() => {
    vi.useFakeTimers();
    told = [];
    runs = new Runs((_, live) => told.push(live));
    runs.begin(KEY, 'r');
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('thinks until it says or does something', () => {
    expect(told).toMatchObject([{ runId: 'r', text: '', doing: { say: 'doing.thinking' }, steps: 0, said: [] }]);
    expect(hear(text('Let me'))).toMatchObject({ text: 'Let me' });
    expect(runs.get(KEY)).not.toHaveProperty('doing');
  });

  it.each([
    ['whole replies', [text('Let me look.'), tool('1'), text('Let me look.\n\nFound it.')]],
    ['pieces', [text('Let me', 'delta'), text(' look.', 'delta'), tool('1'), text('Found it.', 'delta')]],
    ['whole messages', [text('Let me look.'), tool('1'), text('Found it.')]],
  ])('settles a paragraph when a step follows it, from %s', (_, updates) => {
    expect(hear(...updates)).toMatchObject({ said: ['Let me look.'], text: 'Found it.', steps: 1 });
  });

  it('keeps each piece of commentary in its place, also when it grows late', () => {
    hear(comment('c1', 'First I read'), comment('c1', 'First I read the file.'), tool('1'), comment('c2', 'Now I write.'), comment('c1', 'First I read'));
    expect(hear(text('Done.'))).toMatchObject({ said: ['First I read the file.', 'Now I write.'], text: 'Done.' });
  });

  it('does not say twice what turns out to be commentary', () => {
    expect(hear(text('First I read'), comment('c1', 'First I read the file.'), text('First I readDone.'))).toMatchObject({
      said: ['First I read the file.'], text: 'Done.',
    });
  });

  it('says what the last step that still runs is doing', () => {
    hear(tool('1'), tool('2', { title: 'Read', rawInput: { file_path: '/work/a.ts' } }));
    const second = runs.get(KEY)!.doing;
    hear({ type: 'tool_call_update', toolCallId: '2', status: 'success' });
    expect(runs.get(KEY)!.doing).not.toEqual(second);
    hear({ type: 'tool_call_update', toolCallId: '1', status: 'error' });
    expect(runs.get(KEY)).toMatchObject({ steps: 2, doing: { say: 'doing.thinking' } });
    expect(hear(tool('3', { doing: { say: 'doing.web' } }))).toMatchObject({ doing: { say: 'doing.web' } });
    expect(hear(tool('4', { title: 'mcp__clawket__send_files' }))).toMatchObject({ doing: { say: 'doing.sharing' } });
  });

  it('shows nothing of a reply that nobody is to see', () => {
    expect(hear(text('NO_RE')).text).toBe('');
    expect(hear(text('NO_REPLY')).text).toBe('');
  });

  it('is told at most every 60 ms, with the newest words last', () => {
    told.length = 0;
    for (let at = 1; at <= 60; at += 1) {
      hear(text('x'.repeat(at)));
      vi.advanceTimersByTime(10);
    }
    vi.advanceTimersByTime(60);
    expect(told.length).toBeGreaterThan(5);
    expect(told.length).toBeLessThanOrEqual(11);
    expect(told.at(-1)!.text).toHaveLength(60);
  });

  it('does not come back once it is over', () => {
    hear(text('Done.'));
    expect(runs.end(KEY, 'r')).toMatchObject({ words: 'Done.' });
    vi.advanceTimersByTime(100);
    expect(told).toHaveLength(1);
    expect(runs.begin(KEY, 'r')).toBe(false);
    expect(runs.end(KEY, 'r')).toBeUndefined();
    expect(runs.begin(KEY, 'r2')).toBe(true);
    // What is late about the old one says nothing about the new one.
    hear(text('late'));
    expect(runs.end(KEY, 'r')).toBeUndefined();
    expect(runs.get(KEY)).toMatchObject({ runId: 'r2', text: '' });
    runs.end(KEY, 'r2');
    expect(runs.last(KEY)).toBe('r2');
  });
});
