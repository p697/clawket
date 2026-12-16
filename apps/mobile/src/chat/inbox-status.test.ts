import { inboxWorking, needsReview, requestKind, waitingLabels } from './inbox-status';

it('combines fresh live activity and the conversation list without counting a request as work', () => {
  expect(inboxWorking(undefined, false, true)).toBe(true);
  expect(inboxWorking(undefined, true, false)).toBe(true);
  expect(inboxWorking(undefined, true, true)).toBe(true);
  expect(inboxWorking(undefined, false, false)).toBe(false);
  expect(inboxWorking('approval', false, true)).toBe(false);
  expect(inboxWorking('input', true, true)).toBe(false);
});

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
