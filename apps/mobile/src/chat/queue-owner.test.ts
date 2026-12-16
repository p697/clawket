import { sameQueueOwner } from './queue-owner';

it('keeps a queue on the original instance even with identical connection and conversation IDs', () => {
  const original = { epoch: { id: 'a' }, source: 'conversation' };
  expect(sameQueueOwner(original, null)).toBe(false);
  expect(sameQueueOwner(original, { ...original, epoch: { id: 'a' } })).toBe(false);
  expect(sameQueueOwner(original, { ...original, source: 'another' })).toBe(false);
  expect(sameQueueOwner(original, { ...original })).toBe(true);
});

it('keeps a known transcript through an unavailable catalog read, never through a confirmed replacement', () => {
  const original = { epoch: 0, source: 'chat' };
  expect(sameQueueOwner(original, { epoch: 0 })).toBe(true);
  expect(sameQueueOwner(original, { epoch: 0, source: null })).toBe(false);
  expect(sameQueueOwner(original, { epoch: 1, source: 'chat' })).toBe(false);
  expect(sameQueueOwner({ epoch: 0 }, { epoch: 0, source: 'chat' })).toBe(true);
});
