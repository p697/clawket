import { needsReview, requestKind, waitingLabels } from './inbox-status';

it('keeps decisions, questions and failures separate from idle conversations', () => {
  const labels = waitingLabels((key) => key);
  expect(labels[requestKind('approval')!]).toBe('Waiting for your approval');
  expect(labels[requestKind('input')!]).toBe('Waiting for your answer');
  for (const kind of ['error', 'cron_failed'] as const) {
    expect(needsReview(kind)).toBe(true);
    expect(requestKind(kind)).toBeUndefined();
  }
  for (const kind of [null, undefined]) {
    expect(requestKind(kind)).toBeUndefined();
    expect(needsReview(kind)).toBe(false);
  }
});
