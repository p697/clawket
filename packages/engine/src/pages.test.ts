import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@clawket/agent-protocol';
import type { Page, Stamp } from './backend';
import { Pages, type Source } from './pages';

const row = (id: string, role: ChatMessage['role'], text: string, more: Partial<ChatMessage> = {}) => ({ id, role, text, ...more }) as ChatMessage;

describe('pages', () => {
  let stamp: Stamp | undefined;
  let reads: { session: string; quiet?: true; cursor?: string }[];
  let answer: (cursor?: string) => Page;
  let isBusy: boolean;
  let pages: Pages;
  const source = (session = 'a'): Source => ({
    key: `codex:${session}`,
    session,
    backend: {
      stamp: () => stamp,
      page: async (session: string, options: { cursor?: string; quiet?: true }) => {
        reads.push({ session, ...options });
        return answer(options.cursor);
      },
    } as unknown as Source['backend'],
  });

  beforeEach(() => {
    vi.useFakeTimers();
    stamp = { mark: '1', exact: true };
    reads = [];
    answer = () => ({ messages: [row('1', 'user', 'Hello')] });
    isBusy = false;
    pages = new Pages(() => isBusy);
  });
  afterEach(() => {
    pages.stop();
    vi.useRealTimers();
  });

  it('cannot resurrect a removed history when a late read finishes', async () => {
    const pending = pages.latest(source());
    pages.forget(source().key);
    await pending;
    expect(pages.current(source())).toBeUndefined();
  });

  it('keeps a partial history visible but never settles or caches it, even when only an older page was partial', async () => {
    answer = cursor => cursor
      ? { messages: [row('1', 'user', 'Question')], incomplete: true }
      : { messages: [row('2', 'assistant', 'Answer')], cursor: 'more' };
    expect(await pages.latest(source())).toMatchObject({ incomplete: true, messages: [{ id: '1' }, { id: '2' }] });
    expect(pages.isSettled(source())).toBe(false);
    answer = () => ({ messages: [row('3', 'user', 'New message')] });
    expect(await pages.latest(source())).toEqual({ messages: [row('3', 'user', 'New message')] });
    expect(pages.isSettled(source())).toBe(true);
  });

  it('are read once while nothing changes, and by one reader at a time', async () => {
    await Promise.all([pages.latest(source()), pages.latest(source())]);
    await pages.latest(source());
    expect(reads).toHaveLength(1);
    expect(pages.isSettled(source())).toBe(true);
    stamp = { mark: '2', exact: true };
    expect(pages.isSettled(source())).toBe(false);
    await pages.latest(source());
    await pages.latest(source(), { anew: true });
    expect(reads).toHaveLength(3);
    stamp = undefined;
    await pages.latest(source());
    await pages.latest(source());
    expect(reads).toHaveLength(5);
  });

  it('are not trusted when their content changed while they were read, or the mark is ahead of it', async () => {
    answer = () => {
      stamp = { mark: '2', exact: true };
      return { messages: [] };
    };
    await pages.latest(source());
    expect(pages.isSettled(source())).toBe(false);
    answer = () => ({ messages: [] });
    stamp = { mark: '3' };
    await pages.latest(source());
    expect(pages.isSettled(source())).toBe(false);
    vi.advanceTimersByTime(5_000);
    await pages.latest(source());
    expect(pages.isSettled(source())).toBe(true);
  });

  it('go back to the prompt of their first turn', async () => {
    answer = (cursor) => {
      const at = Number(cursor ?? 3);
      return { messages: [row(String(at), at === 1 ? 'user' : 'assistant', `text ${at}`)], ...(at > 0 ? { cursor: String(at - 1) } : {}) };
    };
    const page = await pages.latest(source());
    expect(page.messages.map(({ id }) => id)).toEqual(['1', '2', '3']);
    expect(page.cursor).toBe('0');
    answer = () => ({ messages: [row('x', 'assistant', 'endless')], cursor: 'more' });
    expect((await pages.older(source(), 'more')).messages).toHaveLength(6);
  });

  it('are kept without the long output of steps that went well', async () => {
    const tool = (status: 'success' | 'error', output: string) => row(status, 'tool' as ChatMessage['role'], '', { tool: { name: 'Bash', status, output } });
    answer = () => ({ messages: [row('1', 'user', 'Hello'), tool('success', 'x'.repeat(5_000)), tool('error', 'y'.repeat(5_000)), tool('success', '{"childSessionKey":"b"}')] });
    await pages.latest(source());
    const { messages } = await pages.latest(source());
    expect(reads).toHaveLength(1);
    expect(messages.map(({ tool: one }) => String(one?.output ?? '').length)).toEqual([0, 0, 5_000, 23]);
  });

  it('are read ahead of time quietly, one after the other, and only once they are at rest', async () => {
    const wanted = ['a', 'b', 'c'].map(source);
    await pages.ahead(wanted);
    expect(reads).toEqual([]);
    await vi.advanceTimersByTimeAsync(9_000);
    isBusy = true;
    const ahead = pages.ahead(wanted);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(reads).toEqual([]);
    isBusy = false;
    await vi.advanceTimersByTimeAsync(210);
    expect(reads).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_000);
    await ahead;
    expect(reads).toEqual(['a', 'b', 'c'].map((session) => ({ session, quiet: true })));
    await pages.ahead(wanted);
    await pages.latest(source('b'));
    expect(reads).toHaveLength(3);
  });

  it('do not fill the memory', async () => {
    for (let at = 0; at < 100; at += 1) await pages.latest(source(`s${at}`));
    expect(pages.current(source('s0'))).toBeUndefined();
    expect(pages.current(source('s99'))).toBeDefined();
    answer = () => ({ messages: [row('1', 'user', 'x'.repeat(7_000_000))] });
    await pages.latest(source('large'));
    expect(pages.current(source('large'))).toBeUndefined();
    // It is not read again and again for that.
    expect(pages.isSettled(source('large'))).toBe(true);
    expect(pages.current(source('s99'))).toBeDefined();
  });
});
