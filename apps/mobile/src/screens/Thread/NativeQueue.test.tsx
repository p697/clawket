import React from 'react';
import { Text } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import { createMockAdapter, type QueueReceipt } from '@clawket/agent-protocol';
import type { ConnectionRuntimeSnapshot } from '../../connection';
import { nativeQueueAdapter } from './native-queue';
import { NativeQueue } from './NativeQueue';

jest.mock('react-native', () => {
  const R = require('react');
  const host = (name: string) => ({ children, ...props }: any) => R.createElement(name, props, children);
  return { Platform: { OS: 'ios' }, View: host('View'), Text: host('Text'), TextInput: host('TextInput'), StyleSheet: { create: (value: unknown) => value } };
});
jest.mock('../../components/ui/Sheet', () => ({ Sheet: ({ visible, children }: any) => visible ? <>{children}</> : null }));
jest.mock('../../components/ui/Banner', () => ({ Banner: ({ message }: any) => {
  const { Text } = require('react-native');
  return <Text>{message}</Text>;
} }));
jest.mock('../../components/ui/Button', () => ({ Button: ({ label, onPress, disabled, testID }: any) => {
  const { Text } = require('react-native');
  return <Text testID={testID} onPress={disabled ? undefined : onPress}>{label}</Text>;
} }));
jest.mock('../../components/ui/FormTextInput', () => ({ FormTextInput: (props: any) => {
  const { TextInput } = require('react-native');
  return <TextInput {...props} />;
} }));
jest.mock('../../services/gateway-auth', () => ({ generateId: () => 'request-id' }));
jest.mock('../../theme', () => ({ useAppTheme: () => ({ theme: { colors: {} } }) }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
let mockSnapshot: ConnectionRuntimeSnapshot;
jest.mock('../../connection', () => ({ getConnectionRuntime: () => ({ getSnapshot: () => mockSnapshot }) }));

const target = { connectionId: 'machine', agentId: 'codex', sessionKey: 'thread' };
function setup() {
  const adapter = createMockAdapter({ connection: { id: 'machine', backendKind: 'codex', transportKind: 'relay',
    label: 'Work', createdAt: 1, isFreeSlot: true } });
  const send = jest.fn(async (): Promise<QueueReceipt> => ({ status: 'queued' }));
  const check = jest.fn(async (): Promise<QueueReceipt> => ({ status: 'queued' }));
  adapter.queuePrompt = send;
  adapter.getQueueReceipt = check;
  Object.defineProperty(adapter, 'state', { value: 'ready' });
  const session = { ...target, key: target.sessionKey, source: 'native', canContinue: false,
    canQueue: true, continuationBlockedReason: 'in_use', hasActiveRun: true };
  mockSnapshot = { activeConnectionId: 'machine', activeState: 'ready', activeAdapter: adapter,
    roster: [{ connection: adapter.connection, source: 'live', agents: [{ agent: { agentId: 'codex' }, sessions: [session] }] }],
  } as unknown as ConnectionRuntimeSnapshot;
  const onQueued = jest.fn();
  const tree = (connected = true, receiptOnly = false) => <NativeQueue adapter={connected && !receiptOnly ? adapter : null} receiptAdapter={connected ? adapter : null} onQueued={onQueued} target={target}
    enabled bottomInset={0}><Text>Copy</Text></NativeQueue>;
  const view = render(tree());
  fireEvent.press(view.getByTestId('native-queue-open'));
  fireEvent.changeText(view.getByTestId('native-queue-message'), 'Run the tests');
  return { view, tree, send, check, adapter, session, onQueued };
}

it('requires exact scope, ready negotiation and explicit live ownership even during execution', () => {
  const { adapter, session } = setup();
  expect(nativeQueueAdapter(mockSnapshot, target)).toBe(adapter);
  for (const patch of [{ recovering: true }, { activeConnectionId: 'other' }, { switching: true },
    { roster: [{ ...mockSnapshot.roster[0], source: 'cache' as const }] }]) {
    expect(nativeQueueAdapter({ ...mockSnapshot, ...patch }, target)).toBeNull();
  }
  for (const patch of [{ sessionKey: 'other' }, { agentId: 'other' }, { connectionId: 'other' }]) {
    expect(nativeQueueAdapter(mockSnapshot, { ...target, ...patch })).toBeNull();
  }
  for (const patch of [{ canQueue: false }, { canContinue: true }, { archived: true }, { source: 'bridge' },
    { continuationBlockedReason: 'ownership_unknown' }]) {
    const initial = { ...session };
    Object.assign(session, patch);
    expect(nativeQueueAdapter(mockSnapshot, target)).toBeNull();
    Object.assign(session, initial, { archived: false });
  }
});

it('coalesces repeated taps, then acknowledges only the queue and preserves explicit alternatives', async () => {
  const { view, send } = setup();
  expect(send).not.toHaveBeenCalled();
  const submit = view.getByTestId('native-queue-submit').props.onPress;
  await act(async () => { submit(); submit(); });
  expect(send).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledWith('thread', 'Run the tests', 'request-id');
  expect(view.getByText('Added to the queue on your computer.')).toBeTruthy();
  expect(view.queryByTestId('native-queue-message')).toBeNull();
  fireEvent.press(view.getByTestId('native-queue-alternatives'));
  expect(view.getByText('Copy')).toBeTruthy();
});

it('retains uncertain text over a connection interruption and only checks the original receipt', async () => {
  const { view, tree, send, check, session, onQueued } = setup();
  send.mockRejectedValueOnce(new Error('timeout'));
  await act(async () => { fireEvent.press(view.getByTestId('native-queue-submit')); });
  view.rerender(tree(false));
  expect(view.queryByTestId('native-queue-open')).toBeNull();
  session.canContinue = true;
  session.canQueue = false;
  view.rerender(tree(true, true));
  fireEvent.press(view.getByTestId('native-queue-open'));
  expect(view.getByTestId('native-queue-message').props).toMatchObject({ editable: false, value: 'Run the tests' });
  await act(async () => { fireEvent.press(view.getByTestId('native-queue-submit')); });
  expect(check).toHaveBeenCalledWith('thread', 'request-id');
  expect(send).toHaveBeenCalledTimes(1);
  expect(onQueued).toHaveBeenCalledWith('thread');
  expect(view.getByText('Added to the queue on your computer.')).toBeTruthy();
  expect(view.queryByTestId('native-queue-open')).toBeNull();
});

it('keeps an explicit rejection visible after the desktop releases the thread', async () => {
  const { view, tree, send, check } = setup();
  send.mockResolvedValueOnce({ status: 'unknown' });
  check.mockResolvedValueOnce({ status: 'rejected', reason: 'unavailable' });
  await act(async () => { fireEvent.press(view.getByTestId('native-queue-submit')); });
  view.rerender(tree(true, true));
  await act(async () => { fireEvent.press(view.getByTestId('native-queue-submit')); });
  expect(view.getByText('Could not queue this message. Check the original chat.')).toBeTruthy();
  expect(view.getByText('Run the tests').props.selectable).toBe(true);
  expect(send).toHaveBeenCalledTimes(1);
  expect(view.queryByTestId('native-queue-open')).toBeNull();
});

it('rejects a stale dispatch and retains the draft after an explicit refusal', async () => {
  const { view, send } = setup();
  mockSnapshot = { ...mockSnapshot, switching: true };
  fireEvent.press(view.getByTestId('native-queue-submit'));
  expect(send).not.toHaveBeenCalled();
  mockSnapshot = { ...mockSnapshot, switching: false };
  send.mockResolvedValueOnce({ status: 'rejected', reason: 'full' });
  await act(async () => { fireEvent.press(view.getByTestId('native-queue-submit')); });
  expect(view.getByTestId('native-queue-message').props).toMatchObject({ editable: true, value: 'Run the tests' });
});

it('recovers the pending key when returning to the same conversation without replaying text', async () => {
  const { view, tree, send, check } = setup();
  send.mockResolvedValueOnce({ status: 'unknown' });
  await act(async () => { fireEvent.press(view.getByTestId('native-queue-submit')); });
  view.unmount();
  const reopened = render(tree());
  fireEvent.press(reopened.getByTestId('native-queue-open'));
  expect(reopened.getByTestId('native-queue-message').props).toMatchObject({ editable: false, value: 'Run the tests' });
  await act(async () => { fireEvent.press(reopened.getByTestId('native-queue-submit')); });
  expect(check).toHaveBeenCalledWith('thread', 'request-id');
  expect(send).toHaveBeenCalledTimes(1);
});
