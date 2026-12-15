import type { UiMessage } from '../../types/chat';
import { canSwipeToReply, REPLY_SWIPE, replyDrag, replyReady } from './replySwipe';

const reply: UiMessage = { id: 'answer', role: 'assistant', text: 'See you at noon.' };

it('allows a trailing swipe on settled text, keeping interactive content available to horizontal readers', () => {
  expect(canSwipeToReply(reply, null)).toBe(true);
  expect(canSwipeToReply({ ...reply, role: 'user' }, 'delivered')).toBe(true);
  for (const text of [
    '  ', 'Three\n```ts\nconst x = 3', '~~~sh\necho test\n~~~', '    code',
    '| A | B |\n| :---: | :--- |', 'A | B\n--- | ---\nabc | def',
  ]) expect(canSwipeToReply({ ...reply, text }, null)).toBe(false);
  expect(canSwipeToReply({ ...reply, text: 'Use `inline` code or a | b.' }, null)).toBe(true);
});

it('reserves media, tool, approval and unconfirmed rows for explicit actions', () => {
  const blocked: Partial<UiMessage>[] = [
    { role: 'tool' }, { role: 'system' }, { toolName: 'Read' }, { streaming: true },
    { approval: {} as UiMessage['approval'] }, { delivery: 'queued' }, { sendUncertain: true },
    { imageUris: ['preview'] }, { fileAttachments: [{} as any] }, { artifactAttachments: [{} as any] },
  ];
  for (const patch of blocked) expect(canSwipeToReply({ ...reply, ...patch }, null)).toBe(false);
  for (const status of ['held', 'queued', 'uncertain', 'sending'] as const) {
    expect(canSwipeToReply({ ...reply, role: 'user' }, status)).toBe(false);
  }
});

it.each([true, false])('mirrors the drag and applies resistance only past the release threshold, RTL %s', rtl => {
  const sign = rtl ? 1 : -1;
  expect(replyDrag(-sign * 150, rtl)).toBe(0);
  expect(replyDrag(sign * 40, rtl)).toBe(40);
  expect(replyDrag(sign * REPLY_SWIPE.distance, rtl)).toBe(REPLY_SWIPE.distance);
  expect(replyDrag(sign * 80, rtl)).toBeGreaterThan(REPLY_SWIPE.distance);
  expect(replyDrag(sign * 500, rtl)).toBe(REPLY_SWIPE.maximum);
  expect(replyReady(REPLY_SWIPE.distance, 0, 1)).toBe(true);
  expect(replyReady(REPLY_SWIPE.distance - 1, 0, 1)).toBe(false);
  expect(replyReady(REPLY_SWIPE.distance, -50, 1)).toBe(false);
  expect(replyReady(REPLY_SWIPE.distance, 0, 2)).toBe(false);
});
