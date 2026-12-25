import React from 'react';
import { Text } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { act, fireEvent, render } from '@testing-library/react-native';
import { createMockAdapter, type QueueReceipt } from '@clawket/agent-protocol';
import type { ConnectionRuntimeSnapshot } from '../../connection';
import { generateId } from '../../services/gateway-auth';
import { hasQueueDraft, nativeQueueAdapter, queueEntry, unconfirmedQueue, type QueueTarget } from './native-queue';
import { NativeQueue } from './NativeQueue';

jest.mock('react-native', () => {
  const R = require('react');
  const host = (name: string) => ({ children, ...props }: any) => R.createElement(name, props, children);
  return { Platform: { OS: 'ios' }, Keyboard: { dismiss: jest.fn() }, View: host('View'), Text: host('Text'), TextInput: host('TextInput'), StyleSheet: { create: (value: unknown) => value } };
});
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(async () => true) }));
jest.mock('@gorhom/bottom-sheet', () => ({ BottomSheetScrollView: ({ children }: any) => children }));
jest.mock('../../components/ui/Sheet', () => ({ Sheet: ({ visible, children, footer, ...props }: any) =>
  visible ? require('react').createElement('Sheet', props, children, footer) : null }));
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
jest.mock('../../services/gateway-auth', () => ({ generateId: jest.fn(() => 'request-id') }));
jest.mock('../../theme', () => ({ useAppTheme: () => ({ theme: { colors: {} } }) }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
let mockSnapshot: ConnectionRuntimeSnapshot;
jest.mock('../../connection', () => ({ getConnectionRuntime: () => ({ getSnapshot: () => mockSnapshot }) }));

const target: QueueTarget = { connectionId: 'machine', agentId: 'codex', sessionKey: 'thread' };
function backend() {
  const adapter = createMockAdapter({ connection: { id: 'machine', backendKind: 'codex', transportKind: 'relay',
    label: 'Work', createdAt: 1, isFreeSlot: true } });
  const send = jest.fn(async (): Promise<QueueReceipt> => ({ status: 'queued' }));
  const check = jest.fn(async (): Promise<QueueReceipt> => ({ status: 'queued' }));
  adapter.queuePrompt = send;
  adapter.getQueueReceipt = check;
  Object.defineProperty(adapter, 'state', { value: 'ready' });
  const session = { ...target, key: target.sessionKey, source: 'native', canContinue: false,
    canQueue: true, continuationBlockedReason: 'in_use', hasActiveRun: true };
  const snapshot = { activeConnectionId: 'machine', activeState: 'ready', activeAdapter: adapter,
    roster: [{ connection: adapter.connection, source: 'live', agents: [{ agent: { agentId: 'codex', connectionId: 'machine' }, sessions: [session] }] }],
  } as unknown as ConnectionRuntimeSnapshot;
  const onQueued = jest.fn();
  const tree = (connected = true, receiptOnly = false, route = target, enabled = true) => {
    mockSnapshot = connected ? snapshot : { ...snapshot, activeAdapter: null };
    return <NativeQueue adapter={connected && !receiptOnly ? adapter : null} receiptAdapter={connected ? adapter : null}
      showDraft={receiptOnly && hasQueueDraft(adapter, route) && !!nativeQueueAdapter(mockSnapshot, route, 'draft')}
      onQueued={onQueued} target={route} conversationTitle="Market list" enabled={enabled} bottomInset={0}><Text>Copy</Text></NativeQueue>;
  };
  return { tree, send, check, adapter, session, onQueued };
}

function setup() {
  const owner = backend();
  const view = render(owner.tree());
  fireEvent.press(view.getByTestId('native-queue-open'));
  fireEvent.changeText(view.getByTestId('native-queue-message'), 'Run the tests');
  return { view, ...owner };
}

it.each([
  Array.from('Bring a blue cart.', (_, index) => 'Bring a blue cart.'.slice(0, index + 1)),
  ['Bring a blue cart.', 'Bring a blue car', 'Bring a b', 'Bring', '', '🌷', '', 'A\nB\nC', 'A\nB'],
  ['d', 'da', 'dai', '带', '带y', '带yi', '带一', '带一辆', '带一辆lan', '带一辆蓝', '带一辆蓝色小车。'],
].map(edits => ({ edits, end: edits.at(-1) })))('saves every edit in a single native change burst ending in $end', ({ edits, end }) => {
  const { view, adapter, tree, send } = setup();
  const editor = view.getByTestId('native-queue-message').props.nativeEditSession;
  expect(editor).toBeDefined();
  const edit = view.getByTestId('native-queue-message').props.onChangeText;
  const { entry } = queueEntry(adapter, target);
  act(() => {
    for (const text of edits) {
      edit(text);
      expect(entry.read().draft).toBe(text);
    }
  });
  expect(view.getByTestId('native-queue-message').props.value).toBe(end);
  expect(view.getByTestId('native-queue-message').props.nativeEditSession).toBe(editor);
  view.rerender(tree(false));
  view.rerender(tree());
  fireEvent.press(view.getByTestId('native-queue-open'));
  expect(view.getByTestId('native-queue-message').props.value).toBe(end);
  expect(view.getByTestId('native-queue-message').props.nativeEditSession).not.toBe(editor);
  expect(send).not.toHaveBeenCalled();
});

it('separates opening a draft from submitting it to the original conversation', () => {
  const { tree, send, check } = backend();
  const view = render(tree());
  fireEvent.press(view.getByText('Write a message…'));
  expect(view.getByTestId('native-queue-sheet').props.title).toBe('Market list');
  fireEvent.changeText(view.getByTestId('native-queue-message'), 'Bring a blue cart.');
  act(() => view.getByTestId('native-queue-sheet').props.onClose());
  expect(view.queryByText('Queue in original chat')).toBeNull();
  fireEvent.press(view.getByText('Continue writing'));
  expect(view.getByTestId('native-queue-message').props.value).toBe('Bring a blue cart.');
  expect(view.getByTestId('native-queue-submit').props.children).toBe('Queue in original chat');
  expect(send).not.toHaveBeenCalled();
  expect(check).not.toHaveBeenCalled();
});

it('does not queue a command Codex would read as a message', () => {
  const { view, send } = setup();
  const refusal = 'This Agent does not support {{command}}.';
  expect(view.queryAllByText(refusal)).toHaveLength(0);
  for (const text of ['/think high', '/status']) {
    fireEvent.changeText(view.getByTestId('native-queue-message'), text);
    expect(view.getAllByText(refusal).length).toBeGreaterThan(0);
    expect(view.getByTestId('native-queue-submit').props.onPress).toBeUndefined();
  }
  fireEvent.changeText(view.getByTestId('native-queue-message'), '/usr/bin is missing');
  expect(view.queryAllByText(refusal)).toHaveLength(0);
  expect(view.getByTestId('native-queue-submit').props.onPress).toEqual(expect.any(Function));
  expect(send).not.toHaveBeenCalled();
});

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

it.each([false, true])('does not query the previous receipt on a replacement with the same chat key (gap: %s)', async gap => {
  const original = setup();
  const replacement = backend();
  const { view } = original;
  original.send.mockResolvedValueOnce({ status: 'unknown' });
  await act(async () => { fireEvent.press(view.getByTestId('native-queue-submit')); });
  if (gap) view.rerender(original.tree(false));
  view.rerender(replacement.tree());
  if (!view.queryByTestId('native-queue-message')) fireEvent.press(view.getByTestId('native-queue-open'));
  await act(async () => { fireEvent.press(view.getByTestId('native-queue-submit')); });
  expect(replacement.check).not.toHaveBeenCalled();
  expect(replacement.send).not.toHaveBeenCalled();
  expect(view.getByTestId('native-queue-message').props).toMatchObject({ value: '', editable: true });
  fireEvent.changeText(view.getByTestId('native-queue-message'), 'Text for B');
  view.rerender(original.tree());
  fireEvent.press(view.getByTestId('native-queue-open'));
  expect(view.getByTestId('native-queue-message').props).toMatchObject({ value: 'Run the tests', editable: false });
  await act(async () => { fireEvent.press(view.getByTestId('native-queue-submit')); });
  expect(original.check).toHaveBeenCalledWith('thread', 'request-id');
  expect(original.send).toHaveBeenCalledTimes(1);
  view.rerender(replacement.tree());
  fireEvent.press(view.getByTestId('native-queue-open'));
  expect(view.getByTestId('native-queue-message').props.value).toBe('Text for B');
});

it('ignores a late queue acceptance after replacing the adapter without leaving the screen', async () => {
  const original = setup();
  const replacement = backend();
  let finish!: (result: QueueReceipt) => void;
  original.send.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  fireEvent.press(original.view.getByTestId('native-queue-submit'));
  original.view.rerender(replacement.tree());
  await act(async () => { finish({ status: 'queued' }); });
  expect(original.onQueued).not.toHaveBeenCalled();
  expect(replacement.onQueued).not.toHaveBeenCalled();
  expect(original.view.queryByText('Added to the queue on your computer.')).toBeNull();
  expect(replacement.check).not.toHaveBeenCalled();
});

it('keeps an unsent draft on its own adapter, through blur, replacement, stale taps and remount', async () => {
  const original = setup();
  const replacement = backend();
  const { view } = original;
  const oldEdit = view.getByTestId('native-queue-message').props.onChangeText;
  const oldSend = view.getByTestId('native-queue-submit').props.onPress;
  view.rerender(original.tree(true, false, target, false));
  view.rerender(original.tree());
  act(() => oldSend());
  expect(original.send).not.toHaveBeenCalled();
  view.rerender(original.tree(false));
  view.rerender(replacement.tree());
  expect(view.getByText('Connection changed. Drafts and receipts stay with the original connection.')).toBeTruthy();
  expect(JSON.stringify(view.toJSON())).not.toContain('Run the tests');
  fireEvent.press(view.getByTestId('native-queue-open'));
  expect(view.getByTestId('native-queue-message').props.value).toBe('');
  fireEvent.changeText(view.getByTestId('native-queue-message'), 'Private B');
  view.rerender(original.tree());
  fireEvent.press(view.getByTestId('native-queue-open'));
  act(() => { oldEdit('Stale A'); oldSend(); });
  expect(view.getByTestId('native-queue-message').props.value).toBe('Run the tests');
  expect(JSON.stringify(view.toJSON())).not.toContain('Private B');
  view.unmount();
  const reopened = render(replacement.tree());
  fireEvent.press(reopened.getByTestId('native-queue-open'));
  expect(reopened.getByTestId('native-queue-message').props.value).toBe('Private B');
  expect(original.send).not.toHaveBeenCalled();
  expect(replacement.send).not.toHaveBeenCalled();
});

it.each(['queued', 'rejected', 'unknown'] as const)('keeps an edited draft on B when a check on A settles as %s', async status => {
  const original = setup();
  const replacement = backend();
  const { view } = original;
  original.send.mockResolvedValueOnce({ status: 'unknown' });
  await act(async () => { fireEvent.press(view.getByTestId('native-queue-submit')); });
  let settle!: (receipt: QueueReceipt) => void;
  original.check.mockImplementationOnce(() => new Promise(resolve => { settle = resolve; }));
  fireEvent.press(view.getByTestId('native-queue-submit'));
  expect(original.check).toHaveBeenCalledTimes(1);
  view.rerender(replacement.tree());
  fireEvent.press(view.getByTestId('native-queue-open'));
  fireEvent.changeText(view.getByTestId('native-queue-message'), 'Another draft');
  await act(async () => { settle(status === 'rejected' ? { status, reason: 'full' } : { status }); });
  expect(view.getByTestId('native-queue-message').props).toMatchObject({ value: 'Another draft', editable: true });
  expect(JSON.stringify(view.toJSON())).not.toContain('Run the tests');
  expect(original.onQueued).not.toHaveBeenCalled();
  expect(replacement.onQueued).not.toHaveBeenCalled();
  expect(replacement.check).not.toHaveBeenCalled();
  expect(replacement.send).not.toHaveBeenCalled();
  view.rerender(original.tree());
  fireEvent.press(view.getByTestId('native-queue-open'));
  expect(view.getByTestId('native-queue-message').props).toMatchObject({
    value: status === 'queued' ? '' : 'Run the tests', editable: status !== 'unknown',
  });
  expect(original.send).toHaveBeenCalledTimes(1);
});

it('keeps two pending receipts separate even with identical request IDs and chat addresses', async () => {
  const a = setup();
  const b = backend();
  a.send.mockResolvedValueOnce({ status: 'unknown' });
  b.send.mockResolvedValueOnce({ status: 'unknown' });
  await act(async () => { fireEvent.press(a.view.getByTestId('native-queue-submit')); });
  a.view.rerender(b.tree());
  fireEvent.press(a.view.getByTestId('native-queue-open'));
  fireEvent.changeText(a.view.getByTestId('native-queue-message'), 'Only B');
  await act(async () => { fireEvent.press(a.view.getByTestId('native-queue-submit')); });
  a.view.rerender(a.tree());
  fireEvent.press(a.view.getByTestId('native-queue-open'));
  await act(async () => { fireEvent.press(a.view.getByTestId('native-queue-submit')); });
  expect(a.check).toHaveBeenCalledWith('thread', 'request-id');
  expect(b.check).not.toHaveBeenCalled();
  a.view.rerender(b.tree());
  fireEvent.press(a.view.getByTestId('native-queue-open'));
  expect(a.view.getByTestId('native-queue-message').props).toMatchObject({ value: 'Only B', editable: false });
  expect(a.send).toHaveBeenCalledTimes(1);
  expect(b.send).toHaveBeenCalledTimes(1);
});

it.each(['connectionId', 'agentId', 'sessionKey'])('cannot share an input with another %s', field => {
  const { view, tree, send } = setup();
  view.rerender(tree(true, false, { ...target, [field]: 'other' }));
  expect(view.queryByTestId('native-queue-message')).toBeNull();
  fireEvent.press(view.getByTestId('native-queue-open'));
  expect(view.getByTestId('native-queue-message').props.value).toBe('');
  expect(JSON.stringify(view.toJSON())).not.toContain('Run the tests');
  expect(send).not.toHaveBeenCalled();
});

it.each(['queued', 'rejected'] as const)('keeps the next draft when the user checks the earlier message (%s)', async status => {
  const { view, tree, send, check } = setup();
  send.mockResolvedValueOnce({ status: 'unknown' });
  check.mockResolvedValueOnce(status === 'rejected' ? { status, reason: 'full' } : { status });
  await act(async () => { fireEvent.press(view.getByTestId('native-queue-submit')); });
  const request = view.getByTestId('native-queue-message').props.nativeEditSession;
  fireEvent.press(view.getByTestId('native-queue-new'));
  expect(view.getByTestId('native-queue-message').props.nativeEditSession).not.toBe(request);
  fireEvent.changeText(view.getByTestId('native-queue-message'), 'New local draft');
  act(() => view.getByTestId('native-queue-sheet').props.onClose());
  view.rerender(tree(false));
  view.rerender(tree());
  fireEvent.press(view.getByTestId('native-queue-open'));
  expect(view.getByTestId('native-queue-message').props.value).toBe('Run the tests');
  expect(view.getByTestId('native-queue-message').props.nativeEditSession).toBe(request);
  await act(async () => { fireEvent.press(view.getByTestId('native-queue-submit')); });
  if (status === 'queued') fireEvent.press(view.getByTestId('native-queue-open'));
  else expect(view.getByText('Run the tests').props.selectable).toBe(true);
  expect(view.getByTestId('native-queue-message').props).toMatchObject({ value: 'New local draft', editable: true });
  expect(send).toHaveBeenCalledTimes(1);
  expect(check).toHaveBeenCalledTimes(1);
});

it('leaves the text editable when no request key can be issued', async () => {
  const { view, send, check } = setup();
  jest.mocked(generateId).mockImplementationOnce(() => { throw new Error('no entropy'); });
  await act(async () => { fireEvent.press(view.getByTestId('native-queue-submit')); });
  expect(view.getByTestId('native-queue-message').props).toMatchObject({ value: 'Run the tests', editable: true });
  expect(send).not.toHaveBeenCalled();
  expect(check).not.toHaveBeenCalled();
});

it('still offers the earlier receipt if the next draft cannot obtain a request key', async () => {
  const { view, send, check } = setup();
  send.mockResolvedValueOnce({ status: 'unknown' });
  await act(async () => { fireEvent.press(view.getByTestId('native-queue-submit')); });
  fireEvent.press(view.getByTestId('native-queue-new'));
  fireEvent.changeText(view.getByTestId('native-queue-message'), 'New local draft');
  jest.mocked(generateId).mockImplementationOnce(() => { throw new Error('no entropy'); });
  await act(async () => { fireEvent.press(view.getByTestId('native-queue-submit')); });
  expect(view.getByTestId('native-queue-message').props).toMatchObject({ value: 'New local draft', editable: true });
  act(() => view.getByTestId('native-queue-sheet').props.onClose());
  expect(view.getByText('Delivery unconfirmed. Check the original chat before sending again.')).toBeTruthy();
  fireEvent.press(view.getByTestId('native-queue-open'));
  expect(view.getByTestId('native-queue-message').props.value).toBe('Run the tests');
  await act(async () => { fireEvent.press(view.getByTestId('native-queue-submit')); });
  expect(check).toHaveBeenCalledWith('thread', 'request-id');
  expect(send).toHaveBeenCalledTimes(1);
  fireEvent.press(view.getByTestId('native-queue-open'));
  expect(view.getByTestId('native-queue-message').props.value).toBe('New local draft');
});

it('keeps a bounded set of recent receipts without displacing one for an empty form or evicting a live form', () => {
  const { adapter } = backend();
  const item = (n: number) => ({ ...target, sessionKey: String(n) });
  const remember = (n: number) => {
    const { entry } = queueEntry(adapter, item(n));
    entry.replace(entry.read(), { draft: '', pending: { id: String(n), text: 'Question' }, receipt: { status: 'unknown' } });
    return entry;
  };
  const close = remember(0).subscribe(() => {});
  for (let n = 1; n <= 16; n++) remember(n);
  queueEntry(adapter, item(100));
  queueEntry(adapter, item(101));
  expect(unconfirmedQueue(adapter, item(1))?.id).toBe('1');
  queueEntry(adapter, item(1));
  remember(17);
  expect(unconfirmedQueue(adapter, item(1))?.id).toBe('1');
  expect(unconfirmedQueue(adapter, item(2))).toBeUndefined();
  expect(unconfirmedQueue(adapter, item(0))?.id).toBe('0');
  close();
  expect(unconfirmedQueue(adapter, item(0))?.id).toBe('0');
  expect(unconfirmedQueue(adapter, item(3))).toBeUndefined();
  const writing = queueEntry(adapter, item(18)).entry;
  writing.replace(writing.read(), { draft: '', pending: { id: '18', text: 'Question' }, saving: true });
  expect(unconfirmedQueue(adapter, item(4))?.id).toBe('4');
  writing.replace(writing.read(), { ...writing.read(), saving: false, receipt: { status: 'unknown' } });
  expect(unconfirmedQueue(adapter, item(18))?.id).toBe('18');
  expect(unconfirmedQueue(adapter, item(4))).toBeUndefined();
});

it('lets the user inspect and copy their own queue draft once the computer releases the chat', async () => {
  const { session, view, tree, send, check } = setup();
  const copy = jest.mocked(Clipboard.setStringAsync).mockClear();
  Object.assign(session, { canContinue: true, canQueue: false });
  view.unmount();
  const returned = render(tree(true, true));
  expect(returned.queryByTestId('native-queue-open')).toBeNull();
  expect(returned.queryByText('Run the tests')).toBeNull();
  fireEvent.press(returned.getByTestId('native-queue-draft'));
  expect(returned.getByText('Run the tests').props.selectable).toBe(true);
  expect(copy).not.toHaveBeenCalled();
  const stale = returned.getByTestId('native-queue-copy').props.onPress;
  copy.mockResolvedValueOnce(false);
  await act(async () => { fireEvent.press(returned.getByTestId('native-queue-copy')); });
  expect(returned.getByText('Copy failed')).toBeTruthy();
  await act(async () => { fireEvent.press(returned.getByTestId('native-queue-copy')); });
  expect(copy).toHaveBeenLastCalledWith('Run the tests');
  expect(returned.getByText('Copied')).toBeTruthy();
  act(() => returned.getByTestId('native-queue-preview').props.onClose());
  fireEvent.press(returned.getByTestId('native-queue-draft'));
  act(() => { stale(); });
  expect(copy).toHaveBeenCalledTimes(2);
  expect(send).not.toHaveBeenCalled();
  expect(check).not.toHaveBeenCalled();
});

it.each(['blur', 'reconnect', 'access expired', 'new owner', 'new transcript', 'new project', 'archived', 'offline project'] as const)(
  'closes a released draft and rejects old copy actions on %s', change => {
    const { session, view, tree, send, check } = setup();
    const copy = jest.mocked(Clipboard.setStringAsync).mockClear();
    Object.assign(session, { canContinue: true, canQueue: false });
    view.rerender(tree(true, true));
    fireEvent.press(view.getByTestId('native-queue-draft'));
    const stale = view.getByTestId('native-queue-copy').props.onPress;
    if (change === 'new transcript') Object.assign(session, { sessionId: 'other' });
    if (change === 'new project') Object.assign(session, { project: { id: 'other', available: true } });
    if (change === 'archived') Object.assign(session, { archived: true });
    if (change === 'offline project') Object.assign(session, { project: { available: false } });
    if (change === 'access expired') {
      mockSnapshot = { ...mockSnapshot, activePairingRequired: true };
      act(() => { stale(); });
    } else {
      const owner = change === 'new owner' ? backend() : { tree };
      view.rerender(owner.tree(change !== 'reconnect', true, target, change !== 'blur'));
    }
    expect(view.queryByText('Run the tests')).toBeNull();
    expect(view.queryByTestId('native-queue-copy')).toBeNull();
    act(() => { stale(); });
    expect(copy).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(check).not.toHaveBeenCalled();
  },
);

it('shows only the unsubmitted draft while an earlier request still needs a receipt', async () => {
  const { session, view, tree, send, check } = setup();
  send.mockResolvedValueOnce({ status: 'unknown' });
  await act(async () => { fireEvent.press(view.getByTestId('native-queue-submit')); });
  fireEvent.press(view.getByTestId('native-queue-new'));
  fireEvent.changeText(view.getByTestId('native-queue-message'), 'Do not send this');
  Object.assign(session, { canContinue: true, canQueue: false });
  view.rerender(tree(true, true));
  fireEvent.press(view.getByTestId('native-queue-draft'));
  expect(view.getByText('Do not send this')).toBeTruthy();
  expect(view.queryByText('Run the tests')).toBeNull();
  act(() => view.getByTestId('native-queue-preview').props.onClose());
  fireEvent.press(view.getByTestId('native-queue-open'));
  expect(view.getByTestId('native-queue-message').props.value).toBe('Run the tests');
  expect(send).toHaveBeenCalledTimes(1);
  expect(check).not.toHaveBeenCalled();
});
