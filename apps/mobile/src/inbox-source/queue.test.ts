import { EMPTY_MESSAGE_QUEUE, type MessageQueueState } from '../chat/messageQueue';
import { addWaiting, holdWaiting, isWaiting, markSending, pauseAll, putBack, releaseOne, type Letter } from './queue';

const letter = (id: string): Letter => ({ id, nonce: `nonce-${id}`, text: id, images: [], createdAt: 1 });
const why = { say: 'error.sendFailed' as const };
const queue = (...ids: string[]) => ids.reduce((state, id) => addWaiting(state, letter(id)), EMPTY_MESSAGE_QUEUE);
/** Every message as `id`, with `!` when it is held, `*` when it is on its way. */
const read = (state: MessageQueueState) => state.items.map((item) => (
  `${item.id}${item.id === state.sendingId ? '*' : isWaiting(state, item) ? '' : '!'}`));

it('says of each message what a Thread says of all, and a new one releases none', () => {
  const paused = { ...queue('a', 'b'), held: true };
  expect(read(paused)).toEqual(['a!', 'b!']);
  expect(read(addWaiting(paused, letter('c')))).toEqual(['a!', 'b!', 'c']);
  expect(read(addWaiting({ ...paused, sendingId: 'a' }, letter('c')))).toEqual(['a*', 'b!', 'c']);
});

it('holds what waits and leaves the one on its way and the reason of an earlier one', () => {
  const state = putBack(markSending(queue('a', 'b', 'c'), letter('a')), letter('b'), why);
  const held = holdWaiting(state);
  expect(read(held)).toEqual(['a*', 'b!', 'c!']);
  expect(held.items.map((item) => item.held)).toEqual([undefined, why, true]);
  expect(holdWaiting(held)).toBe(held);
});

it('puts one back in its place, or first when it was in none', () => {
  const sending = markSending(queue('a', 'b'), letter('a'));
  expect(read(putBack(sending, letter('a'), why))).toEqual(['a!', 'b']);
  expect(read(putBack(sending, letter('z'), why))).toEqual(['z!', 'a*', 'b']);
});

it('lets out one at a time, never a held or a missing one', () => {
  const state = holdWaiting(queue('a'));
  expect(markSending(state, letter('a'))).toBe(state);
  const next = addWaiting(state, letter('b'));
  expect(markSending(next, letter('x'))).toBe(next);
  const sending = markSending(next, letter('b'));
  expect(read(sending)).toEqual(['a!', 'b*']);
  expect(markSending(sending, letter('b'))).toBe(sending);
});

it('releases one message before the others that wait', () => {
  const state = addWaiting(addWaiting({ ...queue('a', 'b'), held: true }, letter('c')), letter('d'));
  expect(read(releaseOne(state, 'b'))).toEqual(['a!', 'b', 'c', 'd']);
  expect(read(releaseOne(holdWaiting(queue('a', 'b', 'c')), 'c'))).toEqual(['a!', 'b!', 'c']);
  expect(read(releaseOne(state, 'x'))).toEqual(read(state));
});

it('pauses the whole queue for a Thread as soon as one message is held', () => {
  const free = queue('a', 'b');
  expect(pauseAll(free)).toBe(free);
  expect(read(pauseAll(addWaiting(holdWaiting(queue('a')), letter('b'))))).toEqual(['a!', 'b!']);
});
