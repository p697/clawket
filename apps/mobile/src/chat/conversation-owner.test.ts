import { act, renderHook } from '@testing-library/react-native';
import { claimConversation, onConversationOwnerChange } from './conversation-owner';
import { enqueueMessage, MessageQueueStore, messageQueueScopeKey } from './messageQueue';
import { useConversationClaim } from './useConversationClaim';

const SCOPE = messageQueueScopeKey('connection', 'agent:main:main');
const OTHER = messageQueueScopeKey('connection', 'agent:main:other');
const message = (id: string) => ({ id, text: id, images: [], createdAt: 1 });

it('lets the source deliver only while no Thread is mounted', () => {
  const source = claimConversation(SCOPE, 'source');
  const elsewhere = claimConversation(OTHER, 'source');
  expect([source.owns(), elsewhere.owns()]).toEqual([true, true]);
  const thread = claimConversation(SCOPE, 'thread');
  expect([source.owns(), thread.owns(), elsewhere.owns()]).toEqual([false, true, true]);
  // A source that starts after the Thread does not take over either.
  const late = claimConversation(SCOPE, 'source');
  expect([source.owns(), thread.owns(), late.owns()]).toEqual([false, true, false]);
  thread.release();
  expect([source.owns(), thread.owns(), late.owns()]).toEqual([false, false, true]);
  late.release();
  expect(source.owns()).toBe(true);
  source.release();
  elsewhere.release();
  expect(source.owns()).toBe(false);
});

it('gives a message to its owner once, and nothing to anyone else', () => {
  const store = new MessageQueueStore();
  for (const id of ['one', 'two']) store.update(SCOPE, state => enqueueMessage(state, message(id)));
  const source = claimConversation(SCOPE, 'source');
  const thread = claimConversation(SCOPE, 'thread');
  expect(store.take(source)).toBeNull();
  expect(store.read(SCOPE).sendingId).toBeNull();
  expect(store.take(thread)?.id).toBe('one');
  // It is on its way: not even the owner gets it, or the next one, a second time.
  expect(store.take(thread)).toBeNull();
  thread.release();
  expect(store.take(source)).toBeNull();
  source.release();
  expect(store.take(source)).toBeNull();
});

it('hands the queue between two mounted Threads, and tells them', () => {
  const heard = jest.fn();
  const stop = onConversationOwnerChange(heard);
  const first = renderHook(({ scope }: { scope: string | null }) => useConversationClaim(scope), { initialProps: { scope: SCOPE as string | null } });
  expect(first.result.current?.owns()).toBe(true);
  const second = renderHook(() => useConversationClaim(SCOPE));
  expect([first.result.current, second.result.current?.owns()]).toEqual([null, true]);
  act(() => second.unmount());
  expect(first.result.current?.owns()).toBe(true);
  act(() => first.rerender({ scope: OTHER }));
  expect(first.result.current?.scopeKey).toBe(OTHER);
  act(() => first.rerender({ scope: null }));
  expect(first.result.current).toBeNull();
  act(() => first.unmount());
  expect(heard).toHaveBeenCalled();
  stop();
});
