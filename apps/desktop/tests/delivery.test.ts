import { describe, expect, it, vi } from 'vitest';
import { Drafts, changedSource, editDraft, scopedDraft } from '../src/outbox';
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

describe('replacement conversations at the same address', () => {
  it('keeps a delayed queue receipt on its original connection while editing the next draft', () => {
    const drafts = new Drafts();
    drafts.set('a', { text: 'queue once', epoch: 1, source: 'chat' });
    const first = drafts.begin('a', true, undefined, 'chat', 1)!;
    const editing = editDraft(drafts.get('a')!, { text: 'keep me' }, 2, 'chat');
    expect(editing).toMatchObject({ epoch: 1, source: 'chat', pending: true, echo: first });
    drafts.set('a', editing);
    drafts.settle('a', first.nonce, 'queued');
    const next = scopedDraft(drafts.get('a')!, 'queue', 2, 'chat');
    expect(next).toEqual({ text: 'keep me', epoch: 1, source: 'chat' });
    expect(changedSource(next, 2, 'chat')).toBe(false);
    drafts.set('a', next);
    const second = drafts.begin('a', true, undefined, 'chat', 2)!;
    drafts.settle('a', first.nonce, 'queued');
    expect(drafts.get('a')).toMatchObject({ epoch: 2, pending: true, echo: second });
  });

  it('never checks an unknown queue submission against a replacement with matching history', async () => {
    const { drafts, echo, reads } = pending(true);
    const next = editDraft(drafts.get('a')!, { text: 'edited later' }, 2, 'chat');
    drafts.set('a', next);
    const current = () => !changedSource(drafts.get('a')!, 2, 'chat');
    const receipt = vi.fn(async (): Promise<Receipt> => ({ status: 'queued' }));
    await drafts.review('a', echo.nonce, { ...reads, current, receipt });
    expect(receipt).not.toHaveBeenCalled();
    expect(reads.history).not.toHaveBeenCalled();
    expect(drafts.get('a')).toMatchObject({ epoch: 1, receipt: 'unknown', echo });
    drafts.dismiss('a', echo.nonce);
    expect(current()).toBe(true);
    expect(drafts.get('a')).toEqual({ text: 'edited later', epoch: 1, source: 'chat' });
  });

  it.each([false, true])('protects the submitted turn separately from the next draft (queue=%s)', (queue) => {
    const { drafts, echo } = pending(queue);
    const original = drafts.get('a')!;
    const image = { type: 'image' as const, mimeType: 'image/png', content: 'AA==' };
    const quote = { text: 'separate quote', attribution: 'Kite' };
    const previous = [{ nonce: 'earlier', text: 'previous turn' }];
    for (const state of [
      { pending: true, receipt: undefined },
      { pending: false, receipt: 'unknown' as const },
      { pending: false, receipt: 'rejected' as const },
    ]) {
      const before = { ...original, quote, image, previous, ...state };
      drafts.set('a', before);
      expect(scopedDraft(before, 'send', 1, 'other')).toBe(before);
      for (const choice of ['use', 'clear'] as const) {
        drafts.resolveSource('a', before, 1, 'other', choice);
        expect(drafts.get('a')).toBe(before);
      }
    }
    drafts.dismiss('a', echo.nonce);
    const next = drafts.get('a')!;
    expect(changedSource(next, 1, 'other')).toBe(true);
    expect(drafts.begin('a', false, 'row', 'other')).toBeUndefined();
    expect(drafts.begin('a', false, 'row', undefined, 2)).toBeUndefined();
    drafts.resolveSource('a', next, 2, 'other', 'use');
    const carried = { text: 'next', epoch: 2, source: 'other', quote, image };
    expect(drafts.get('a')).toEqual(carried);
    drafts.settle('a', echo.nonce, 'accepted');
    expect(drafts.get('a')).toEqual(carried);
    const sent = drafts.begin('a', false, 'row', 'other', 2)!;
    expect(sent.nonce).not.toBe(echo.nonce);
    expect(sent.text).toContain('separate quote');
    expect(sent.text).not.toContain(echo.text);
  });

  it('cannot clear a newer edit or a draft returned to its verified conversation', () => {
    const { drafts, echo } = pending();
    drafts.dismiss('a', echo.nonce);
    const before = drafts.get('a')!;
    const latest = { ...before, text: 'revised' };
    drafts.set('a', latest);
    drafts.resolveSource('a', before, 2, 'other', 'clear');
    drafts.resolveSource('a', latest, 2, 'chat', 'clear');
    expect(drafts.get('a')).toBe(latest);
    drafts.resolveSource('a', latest, 2, 'other', 'clear');
    expect(drafts.get('a')).toEqual({ text: '' });
  });

  it('retires a delivered echo only after replacement history is loaded', () => {
    const { drafts, echo } = pending(false, '');
    drafts.settle('a', echo.nonce, 'accepted');
    const delivered = drafts.get('a')!;
    expect(scopedDraft(delivered, 'send', 2)).toBe(delivered);
    expect(scopedDraft(delivered, 'send', 2, 'chat')).toBe(delivered);
    expect(scopedDraft(delivered, 'send', 2, null).echo).toBeUndefined();
    const empty = scopedDraft(delivered, 'send', 1, 'other');
    expect(changedSource(empty, 1, 'other')).toBe(false);
    expect(empty.nonce).toBeUndefined();
    const next = scopedDraft({ ...delivered, text: 'later' }, 'send', 2, 'other');
    expect(changedSource(next, 2, 'other')).toBe(true);
    expect(next).toEqual({ text: 'later', epoch: 1, source: 'chat' });
  });

  it('keeps the known source across an edit before history loads, even in the same epoch', () => {
    const { drafts, echo } = pending();
    const typed = editDraft(drafts.get('a')!, { text: 'revised offline' }, 1, undefined);
    expect(typed).toMatchObject({ receipt: 'unknown', echo, source: 'chat', epoch: 1 });
    expect(changedSource(typed, 1, 'chat')).toBe(false);
    expect(changedSource(typed, 1, 'other')).toBe(true);
    expect(changedSource(typed, 1, null)).toBe(true);
    drafts.set('a', typed);
    drafts.dismiss('a', echo.nonce);
    const next = editDraft(drafts.get('a')!, { text: 'still here' }, 2, undefined);
    drafts.set('a', next);
    expect(drafts.begin('a', false, undefined, null, 2)).toBeUndefined();
    expect(drafts.begin('a', false, undefined, 'other', 1)).toBeUndefined();
    drafts.resolveSource('a', next, 2, null, 'use');
    expect(drafts.get('a')).toEqual({ text: 'still here', epoch: 2 });
    expect(drafts.begin('a', false, undefined, null, 2)?.text).toBe('still here');
  });
});

describe('a refusal with a reason', () => {
  function refused(next = '') {
    const drafts = new Drafts();
    const quote = { text: 'quoted', attribution: 'Kite' };
    const image = { type: 'image' as const, mimeType: 'image/png', content: 'AA==' };
    drafts.set('a', { text: 'original', quote, image, epoch: 1 });
    const echo = drafts.begin('a', false, undefined, 'chat', 1)!;
    if (next) drafts.set('a', { ...drafts.get('a')!, text: next });
    drafts.settle('a', echo.nonce, 'rejected', 'send_in_use');
    return { drafts, echo, quote, image };
  }

  it('returns the exact composition to an empty composer and forgets the reason on the next send', () => {
    const { drafts, quote, image } = refused();
    expect(drafts.get('a')).toMatchObject({ text: 'original', quote, image, receipt: 'rejected', refusal: 'send_in_use' });
    expect(drafts.get('a')?.echo).toBeUndefined();
    const again = drafts.begin('a', false, undefined, 'chat', 1)!;
    expect(drafts.get('a')?.refusal).toBeUndefined();
    drafts.settle('a', again.nonce, 'unknown', undefined);
    expect(drafts.get('a')).toMatchObject({ receipt: 'unknown', echo: again });
    expect(drafts.get('a')?.refusal).toBeUndefined();
  });

  it('never overwrites a next draft or settles a later send', () => {
    const { drafts, echo } = refused('next');
    expect(drafts.get('a')).toMatchObject({ text: 'next', echo, receipt: 'rejected', refusal: 'send_in_use' });
    expect(drafts.begin('a', false, undefined, 'chat', 1)).toBeUndefined();
    drafts.dismiss('a', echo.nonce);
    expect(drafts.get('a')).toEqual({ text: 'next', epoch: 1, source: 'chat' });
    const later = drafts.begin('a', false, undefined, 'chat', 1)!;
    drafts.settle('a', echo.nonce, 'rejected', 'send_in_use');
    expect(drafts.get('a')).toMatchObject({ text: '', pending: true, echo: later });
  });
});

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
