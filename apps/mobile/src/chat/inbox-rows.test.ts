import type { SessionDescriptor } from '@clawket/agent-protocol';

import { isSavedCopy, takesMessage, takesQueuedMessage } from './inbox-rows';

const native = { source: 'native', canContinue: false, canQueue: true, continuationBlockedReason: 'in_use' } as const;

describe('what a conversation takes from this phone', () => {
  it('needs a clear yes for a conversation of its own program that can only go on in a copy', () => {
    const rows: Array<[Pick<SessionDescriptor, 'canContinue' | 'source'>, boolean, boolean]> = [
      [{}, true, true],
      [{ canContinue: false }, false, false],
      [{ source: 'native' }, true, false],
      [{ source: 'native' }, false, true],
      [{ source: 'native', canContinue: true }, true, true],
    ];
    expect(rows.map(([session, branches]) => takesMessage(session, branches))).toEqual(rows.map((row) => row[2]));
  });

  it('is queued only while another program holds it and says that its queue is open', () => {
    expect(takesQueuedMessage(native)).toBe(true);
    for (const patch of [
      { canQueue: false }, { canContinue: true }, { archived: true }, { source: 'bridge' as const },
      { continuationBlockedReason: 'ownership_unknown' as const }, { project: { id: 'p', name: 'p', path: '/p', available: false } },
    ]) expect(takesQueuedMessage({ ...native, ...patch })).toBe(false);
  });
});

it('trusts rows only of the ready connection in use and of a watched one', () => {
  expect([
    isSavedCopy('live', { ready: true, watched: false }), isSavedCopy('live', { ready: false, watched: false }),
    isSavedCopy('watch', { ready: false, watched: true }), isSavedCopy('watch', { ready: false, watched: false }),
    isSavedCopy('cache', { ready: true, watched: true }),
  ]).toEqual([false, true, false, true, true]);
});
