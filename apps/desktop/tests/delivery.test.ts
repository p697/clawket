import { describe, expect, it, vi } from 'vitest';
import { Drafts } from '../src/outbox';
import { pendingTimeline } from '../src/transcript';
import type { Receipt } from '../src/model';

function pending(queue = false, next = 'next') {
  const drafts = new Drafts();
  drafts.set('a', { text: 'same words', epoch: 1 });
  const echo = drafts.begin('a', queue, undefined, 'chat')!;
  drafts.settle('a', echo.nonce, 'unknown');
  drafts.set('a', { ...drafts.get('a')!, text: next });
  const reads = {
    current: () => true,
    history: vi.fn(async () => true),
  };
  const message = { id: 'real', role: 'user' as const, text: echo.text, idempotencyKey: echo.nonce };
  return { drafts, echo, message, reads };
}

describe('checking an uncertain send', () => {
  it('requires the actual user row, never the on-screen echo, matching text, or a reply', async () => {
    const { drafts, echo, message, reads } = pending();
    const rows = pendingTimeline([], 'chat', undefined, echo);
    expect(rows).toHaveLength(1);
    reads.history.mockImplementation(async () => {
      drafts.reconcile('a', [
        ...rows,
        { ...message, sentLocally: true },
        { ...message, role: 'assistant' },
        { ...message, idempotencyKey: undefined },
        { ...message, idempotencyKey: 'other' },
      ]);
      return true;
    });
    expect(await drafts.review('a', echo.nonce, reads)).toBe('missing');
    expect(reads.history).toHaveBeenCalledTimes(1);
    expect(drafts.get('a')).toMatchObject({ text: 'next', receipt: 'unknown', echo });
    expect(drafts.begin('a', false)).toBeUndefined();
    expect(drafts.reconcile('a', [message])).toBe(echo.nonce);
    expect(drafts.get('a')).toMatchObject({ text: 'next', epoch: 1, source: 'chat' });
    expect(drafts.get('a')?.nonce).toBeUndefined();
  });

  it('distinguishes an inconclusive answer from a failed read without inferring rejection', async () => {
    const { drafts, echo, reads } = pending();
    const receipt = vi.fn(async (): Promise<Receipt> => ({ status: 'unknown' }));
    const review = () => drafts.review('a', echo.nonce, { ...reads, receipt });
    expect(await review()).toBe('missing');
    receipt.mockRejectedValueOnce(Error());
    expect(await review()).toBe('unavailable');
    reads.history.mockRejectedValueOnce(Error());
    expect(await review()).toBe('unavailable');
    expect(drafts.get('a')).toMatchObject({ receipt: 'unknown', text: 'next', echo });
    expect(reads.history).toHaveBeenCalledTimes(3);
  });

  it('accepts proof in current history even when the receipt server is unavailable', async () => {
    const { drafts, echo, message, reads } = pending();
    reads.history.mockImplementation(async () => {
      drafts.reconcile('a', [message]);
      return true;
    });
    await drafts.review('a', echo.nonce, { ...reads, receipt: () => Promise.reject(Error()) });
    expect(drafts.get('a')).toEqual({ text: 'next', epoch: 1, source: 'chat' });
  });

  it.each([false, true])('keeps ordinary and queue receipts separate (queue=%s)', async (queue) => {
    const { drafts, echo, reads } = pending(queue);
    const status = queue ? 'queued' : 'accepted';
    const review = (status: Receipt['status']) =>
      drafts.review('a', echo.nonce, { ...reads, receipt: async () => ({ status }) });
    await review(queue ? 'accepted' : 'queued');
    expect(drafts.get('a')?.receipt).toBe('unknown');
    await review(status);
    expect(drafts.get('a')).toMatchObject({ text: 'next', receipt: status });
    expect(reads.history).toHaveBeenCalledTimes(1);
    drafts.dismiss('a', echo.nonce);
    expect(drafts.get('a')?.receipt).toBe(status);
  });

  it('restores only an explicitly rejected send, without replacing a newer draft', async () => {
    for (const next of ['', 'next']) {
      const { drafts, echo, reads } = pending(false, next);
      await drafts.review('a', echo.nonce, { ...reads, receipt: async () => ({ status: 'rejected' }) });
      expect(drafts.get('a')?.receipt).toBe('rejected');
      drafts.restore('a');
      expect(drafts.get('a')?.text).toBe(next || echo.text);
      expect(drafts.get('a')?.echo).toBe(next ? echo : undefined);
      expect(reads.history).not.toHaveBeenCalled();
    }
  });

  it('ignores a late receipt after switching connections, even when the nonce still exists', async () => {
    const { drafts, echo, reads } = pending();
    let connected = true;
    const review = drafts.review('a', echo.nonce, {
      ...reads,
      current: () => connected,
      receipt: async () => ({ status: 'accepted' }),
    });
    connected = false;
    await review;
    expect(drafts.get('a')?.receipt).toBe('unknown');
    expect(reads.history).not.toHaveBeenCalled();
  });

  it('discards a late rejection and a stale removal after history confirms the old turn', async () => {
    const { drafts, echo, message, reads } = pending();
    const review = drafts.review('a', echo.nonce, { ...reads, receipt: async () => ({ status: 'rejected' }) });
    drafts.reconcile('a', [message]);
    const next = drafts.begin('a', false)!;
    drafts.settle('a', next.nonce, 'unknown');
    drafts.dismiss('a', echo.nonce);
    await review;
    expect(drafts.get('a')).toMatchObject({ echo: next, receipt: 'unknown' });
  });

  it('removes only the specified local copy, keeping the next text, image and earlier turns', () => {
    const { drafts, echo } = pending();
    const image = { type: 'image' as const, mimeType: 'image/png', content: 'AA==' };
    const previous = [{ nonce: 'earlier', text: 'before' }];
    drafts.set('a', { ...drafts.get('a')!, previous, image });
    drafts.dismiss('a', echo.nonce);
    expect(drafts.get('a')).toEqual({ text: 'next', image, previous, epoch: 1, source: 'chat' });
  });
});
