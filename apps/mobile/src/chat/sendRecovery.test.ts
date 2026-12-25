import { act, renderHook } from '@testing-library/react-native';
import { clearUncertainSends, forgetConversationSends, forgetUncertainSend, rememberUncertainSend, recoverUncertainSends, reconcilePromptReceipts, useUncertainSends } from './sendRecovery';
import type { AgentAdapter } from '@clawket/agent-protocol';
import { resolveUserMessageStatus } from './messageDelivery';
import type { UiMessage } from '../types/chat';
import { MemorySendDisk, startOn } from './__fixtures__/memory-send-disk';
import { enqueueMessage, getMessageQueueStore, messageQueueScopeKey, removeQueuedMessage } from './messageQueue';
import { beginSend, unsureSends } from './send-ledger';
const message: UiMessage = { id: 'usr_recovery', role: 'user', text: 'Keep me', idempotencyKey: 'request', imageUris: ['file:///photo'], timestampMs: 10 };

it('hydrates bounded unknown candidates from existing cold-start history and returns only receipt metadata', async () => {
  const cached = Array.from({ length: 25 }, (_, index) => ({ ...message, id: `cold-${index}`, idempotencyKey: `cold-key-${index}`, sendUncertain: true }));
  const adapter = { capabilities: { promptStatus: true }, getPromptStatus: jest.fn().mockResolvedValue({ status: 'recorded', runId: 'receipt' }), prompt: jest.fn() } as unknown as AgentAdapter;
  const view = renderHook<readonly UiMessage[], { history: readonly UiMessage[] }>(({ history }) => useUncertainSends('cold-cache-only', history), { initialProps: { history: cached } });
  expect(view.result.current).toHaveLength(20);
  const receipts = await reconcilePromptReceipts(adapter, 'cold-cache-only', 'session', view.result.current, () => true);
  expect(receipts.size).toBe(5);
  expect([...receipts]).toEqual(Array.from({ length: 5 }, (_, index) => [`cold-key-${20 + index}`, 'receipt']));
  expect(adapter.prompt).not.toHaveBeenCalled();
  const history = cached.map(row => ({ ...row, bridgeRecordedRunId: receipts.get(row.idempotencyKey) }));
  view.rerender({ history });
  expect(view.result.current.at(-1)).toMatchObject({ text: 'Keep me', sendUncertain: true, bridgeRecordedRunId: 'receipt' });
  view.unmount();
  // Held in memory for this run only, like a failure in this run; nothing new is persisted.
  const reopened = renderHook(() => useUncertainSends('cold-cache-only'));
  expect(reopened.result.current).toHaveLength(20);
  expect(reopened.result.current.at(-1)).toMatchObject({ bridgeRecordedRunId: 'receipt' });
  reopened.unmount();
});

it('keeps a cold-start unconfirmed message when the first history read replaces the cache, until its exact echo arrives', () => {
  const cached = { ...message, id: 'usr_cold_unsent', idempotencyKey: 'cold-unsent', sendUncertain: true, timestampMs: 20 };
  const reply = { id: 'assistant-earlier', role: 'assistant' as const, text: 'Earlier reply', timestampMs: 5 };
  const view = renderHook<readonly UiMessage[], { history: readonly UiMessage[] }>(({ history }) => useUncertainSends('cold-replaced', history), { initialProps: { history: [reply, cached] } });
  // The computer's history has never seen it.
  view.rerender({ history: [reply] });
  expect(recoverUncertainSends([reply], view.result.current)).toEqual([reply, expect.objectContaining({ id: 'usr_cold_unsent', text: 'Keep me', sendUncertain: true })]);
  // A different message with the same text is not its echo.
  view.rerender({ history: [reply, { ...message, id: 'native-other', idempotencyKey: 'other', timestampMs: 30 }] });
  expect(view.result.current.map(row => row.id)).toEqual(['usr_cold_unsent']);
  const echo = { ...message, id: 'native-echo', idempotencyKey: 'cold-unsent', timestampMs: 21 };
  view.rerender({ history: [reply, echo] });
  expect(view.result.current).toEqual([]);
  expect(recoverUncertainSends([reply, echo], view.result.current)).toEqual([reply, echo]);
  view.unmount();
});

it('skips cold-start receipt reads when an exact native echo already exists and removes the uncertain copy', () => {
  const cached = { ...message, id: 'cached-cold', sendUncertain: true };
  const native = { ...message, id: 'native-cold' };
  const view = renderHook(() => useUncertainSends('cold-exact-echo', [cached, native]));
  expect(view.result.current).toEqual([]);
  expect(recoverUncertainSends([cached, native], view.result.current)).toEqual([native]);
  view.unmount();
});

it('retains uncertainty and attachments when a read-only receipt proves only Bridge recording', async () => {
  const scope = 'receipt-recorded';
  const getPromptStatus = jest.fn().mockResolvedValue({ status: 'recorded', runId: 'bridge-run' });
  const adapter = { capabilities: { promptStatus: true }, getPromptStatus, prompt: jest.fn() } as unknown as AgentAdapter;
  const view = renderHook(() => useUncertainSends(scope));
  act(() => rememberUncertainSend(scope, message));
  await act(async () => { await reconcilePromptReceipts(adapter, scope, 'session', view.result.current, () => true); });
  expect(getPromptStatus).toHaveBeenCalledWith('session', 'request');
  expect(view.result.current).toEqual([{ ...message, sendUncertain: true, bridgeRecordedRunId: 'bridge-run' }]);
  expect(resolveUserMessageStatus({ messages: recoverUncertainSends([], view.result.current), index: 0, runAcknowledged: true })).toBe('uncertain');
  expect(adapter.prompt).not.toHaveBeenCalled();
  await act(async () => { await reconcilePromptReceipts(adapter, scope, 'session', view.result.current, () => true); });
  expect(getPromptStatus).toHaveBeenCalledTimes(1);
  view.unmount();
});

it('ignores late receipts after the requesting scope has retired', async () => {
  const scope = 'receipt-retired';
  let resolve!: (value: unknown) => void;
  const getPromptStatus = jest.fn(() => new Promise(done => { resolve = done; }));
  const adapter = { capabilities: { promptStatus: true }, getPromptStatus } as unknown as AgentAdapter;
  const view = renderHook(() => useUncertainSends(scope));
  act(() => rememberUncertainSend(scope, message));
  let current = true;
  const pending = reconcilePromptReceipts(adapter, scope, 'session', view.result.current, () => current);
  current = false;
  await act(async () => { resolve({ status: 'recorded', runId: 'old' }); await pending; });
  expect(view.result.current[0].bridgeRecordedRunId).toBeUndefined();
  view.unmount();
});

it('bounds receipt reads and leaves unknown, failed and legacy requests unconfirmed', async () => {
  const scope = 'receipt-bounded';
  const getPromptStatus = jest.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ status: 'unknown' });
  const adapter = { capabilities: { promptStatus: true }, getPromptStatus } as unknown as AgentAdapter;
  const view = renderHook(() => useUncertainSends(scope));
  act(() => { for (let i = 0; i < 10; i++) rememberUncertainSend(scope, { ...message, id: `id-${i}`, idempotencyKey: `key-${i}` }); });
  await act(async () => { await reconcilePromptReceipts(adapter, scope, 'session', view.result.current, () => true); });
  expect(getPromptStatus).toHaveBeenCalledTimes(5);
  expect(view.result.current.every(item => item.sendUncertain && !item.bridgeRecordedRunId)).toBe(true);
  adapter.capabilities.promptStatus = false;
  await act(async () => { await reconcilePromptReceipts(adapter, scope, 'session', view.result.current, () => true); });
  expect(getPromptStatus).toHaveBeenCalledTimes(5);
  view.unmount();
});

it('keeps late failures in their source scope across navigation and remount', () => {
  const first = renderHook<readonly UiMessage[], { scope: string }>(({ scope }) => useUncertainSends(scope), { initialProps: { scope: 'source' } });
  first.rerender({ scope: 'other' });
  act(() => rememberUncertainSend('source', message));
  expect(first.result.current).toEqual([]);
  first.unmount();
  const reopened = renderHook(() => useUncertainSends('source'));
  expect(reopened.result.current).toEqual([{ ...message, sendUncertain: true }]);
  reopened.unmount();
});
it('shows one uncertain bubble even after history refresh, never a sent check', () => {
  for (const history of [[], [message]]) {
    const recovered = recoverUncertainSends(history, [message]);
    expect(recovered).toHaveLength(1);
    expect(resolveUserMessageStatus({ messages: recovered, index: 0, runAcknowledged: true })).toBe('uncertain');
  }
});
it('shows one the user let go of no more, and keeps the others', () => {
  const view = renderHook(() => useUncertainSends('let-go'));
  act(() => {
    rememberUncertainSend('let-go', message);
    rememberUncertainSend('let-go', { ...message, id: 'usr_other', idempotencyKey: 'other' });
  });
  act(() => forgetUncertainSend('let-go', 'request'));
  expect(view.result.current.map(row => row.id)).toEqual(['usr_other']);
  act(() => forgetUncertainSend('let-go', 'nobody-knows'));
  expect(view.result.current).toHaveLength(1);
  view.unmount();
});
it('uses only a matching backend identity to replace uncertainty', () => {
  const echo = { ...message, id: 'server-confirmed' };
  expect(recoverUncertainSends([message, echo], [message])).toEqual([echo]);
  const unrelated = { ...echo, idempotencyKey: 'other' };
  expect(recoverUncertainSends([unrelated], [message])).toHaveLength(2);
});

it('does not accept a reprojected uncertain cache row as a backend acknowledgement', () => {
  const cached = { ...message, id: 'h_user_cached', sendUncertain: true };
  const recovered = recoverUncertainSends([cached], [message]);
  expect(recovered).toEqual([{ ...message, sendUncertain: true }]);
  const confirmed = { ...message, id: 'canonical-native' };
  expect(recoverUncertainSends([cached, confirmed], [message])).toEqual([confirmed]);
});

it.each(['this', 'an earlier'])('forgets the messages of a deleted conversation only, on the disk with their attachments: kept by %s process', async process => {
  let disk = new MemorySendDisk();
  startOn(disk);
  const copied = () => new Promise(resolve => setImmediate(resolve));
  const photo = { uri: 'file:///cache/photo.jpg', base64: 'AAA', mimeType: 'image/jpeg' };
  const [deleted, other] = ['deleted', 'other'].map(key => messageQueueScopeKey('forget', key)) as [string, string];
  for (const scope of [deleted, other]) {
    const item = { id: `usr_${scope}`, nonce: `sent-${scope}`, text: 'Lost answer', images: [photo], createdAt: 1 };
    getMessageQueueStore().update(scope, state => enqueueMessage(state, item));
    beginSend(scope, item);
    getMessageQueueStore().update(scope, state => removeQueuedMessage(state, item.id));
    rememberUncertainSend(scope, { ...message, id: item.id, idempotencyKey: item.nonce });
    getMessageQueueStore().update(scope, state => enqueueMessage(state, { ...item, id: `usr_2_${scope}`, nonce: `waits-${scope}`, text: 'Waiting' }));
  }
  await copied();
  const names = () => [...disk.copies.values()].flatMap(copies => [...copies.keys()]);
  const kept = names();
  expect(kept).toHaveLength(4);
  if (process === 'an earlier') {
    disk = disk.snapshot();
    clearUncertainSends('forget');
    startOn(disk);
  }
  const left = (scope: string) => [getMessageQueueStore().read(scope).items.length, unsureSends(scope).length];
  expect([left(deleted), left(other)]).toEqual([[1, 1], [1, 1]]);
  const view = renderHook(() => useUncertainSends(deleted));
  expect(view.result.current).toHaveLength(1);
  act(() => forgetConversationSends('forget', 'deleted'));
  expect(view.result.current).toHaveLength(0);
  view.unmount();
  expect(names()).toEqual(kept.filter(name => name.includes('other')));
  expect(names()).toHaveLength(2);
  startOn(disk.snapshot());
  expect([left(deleted), left(other)]).toEqual([[0, 0], [1, 1]]);
  clearUncertainSends('forget');
  startOn(null);
});
