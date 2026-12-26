import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import { composerDraftStorage as store, useComposerDraftPresence } from './composer-drafts';

const row = { connectionId: 'one', agentId: 'main', sessionKey: 'project', canCompose: true };
const other = { ...row, connectionId: 'one.backup' };
const own = store._draftKey(row.agentId, row.sessionKey, row.connectionId);
const sibling = store._draftKey(other.agentId, other.sessionKey, other.connectionId);
const legacy = store._draftKey(row.agentId, row.sessionKey);
const names = jest.mocked(AsyncStorage.getAllKeys);

beforeEach(() => { jest.clearAllMocks(); });

it('scans names once across readers, intersects exact writable scopes and never fetches text', async () => {
  names.mockResolvedValueOnce([own, legacy, 'unused']);
  const first = renderHook((enabled: boolean) => useComposerDraftPresence(enabled), { initialProps: false });
  expect(first.result.current).toBeNull();
  expect(names).not.toHaveBeenCalled();
  first.rerender(true);
  await waitFor(() => expect(first.result.current?.(row)).toBe(true));
  const second = renderHook(() => useComposerDraftPresence(true));
  expect(second.result.current?.(row)).toBe(true);
  for (const patch of [other, { agentId: 'hidden' }, { sessionKey: 'other' },
    { canCompose: false }, { canCompose: undefined }]) {
    expect(second.result.current?.({ ...row, ...patch })).toBe(false);
  }
  first.rerender(false);
  expect(first.result.current).toBeNull();
  const reader = second.result.current;
  await act(async () => { await store.setComposerDraft('main', 'project', 'private edits', 'one'); });
  expect(second.result.current).toBe(reader);
  expect(names).toHaveBeenCalledTimes(1);
  expect(AsyncStorage.getItem).not.toHaveBeenCalled();
  expect(AsyncStorage.multiGet).not.toHaveBeenCalled();
  expect(AsyncStorage.setItem).toHaveBeenCalledTimes(1);
  second.unmount();
  names.mockResolvedValueOnce([legacy]);
  first.rerender(true);
  await waitFor(() => expect(names).toHaveBeenCalledTimes(2));
  expect(first.result.current).toBeNull();
});

it('only publishes committed presence and clears a connection without touching a similar id', async () => {
  names.mockResolvedValueOnce([sibling]);
  const { result } = renderHook(() => useComposerDraftPresence(true));
  await waitFor(() => expect(result.current?.(other)).toBe(true));
  jest.mocked(AsyncStorage.setItem).mockRejectedValueOnce(new Error('cannot write'));
  await act(async () => { await expect(store.setComposerDraft('main', 'project', 'x', 'one')).rejects.toThrow(); });
  expect(result.current?.(row)).toBe(false);
  await act(async () => { await store.setComposerDraft('main', 'project', 'new', 'one'); });
  expect(result.current?.(row)).toBe(true);
  jest.mocked(AsyncStorage.getItem).mockResolvedValueOnce('new');
  await act(async () => { expect(await store.clearComposerDraftIfMatches('main', 'project', 'old', 'one')).toBe(false); });
  expect(result.current?.(row)).toBe(true);
  names.mockResolvedValueOnce([own, sibling, legacy]);
  await act(async () => { await store.clearConnectionComposerDrafts('one'); });
  expect(result.current?.(row)).toBe(false);
  expect(result.current?.(other)).toBe(true);
  expect(AsyncStorage.multiRemove).toHaveBeenCalledWith([own]);
  await act(async () => { await store.setComposerDraft('main', 'project', '', 'one.backup'); });
  expect(result.current).toBeNull();
});

it('drops old reads on unmount and serializes an edit followed by its removal', async () => {
  let finish!: (value: string[]) => void;
  names.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce([sibling]);
  const first = renderHook(() => useComposerDraftPresence(true));
  await waitFor(() => expect(finish).toBeDefined());
  first.unmount();
  const second = renderHook(() => useComposerDraftPresence(true));
  await act(async () => {
    finish([own]);
    await Promise.all([
      store.setComposerDraft('main', 'project', 'draft', 'one'),
      store.setComposerDraft('main', 'project', '', 'one'),
    ]);
  });
  expect(second.result.current?.(other)).toBe(true);
  expect(second.result.current?.(row)).toBe(false);
});

it('recovers after a failed initial lookup without publishing an unowned legacy draft', async () => {
  names.mockRejectedValueOnce(new Error('index unavailable'));
  const { result } = renderHook(() => useComposerDraftPresence(true));
  await act(async () => { await store.setComposerDraft('main', 'project', 'old'); });
  expect(result.current).toBeNull();
  await act(async () => { await store.setComposerDraft('main', 'project', 'recovered', 'one'); });
  expect(result.current?.(row)).toBe(true);
  jest.mocked(AsyncStorage.getItem).mockResolvedValueOnce('recovered');
  await act(async () => { expect(await store.clearComposerDraftIfMatches('main', 'project', 'recovered', 'one')).toBe(true); });
  expect(result.current).toBeNull();
});

it('restores scoped text to the requesting phone page only, ignoring ambiguous old keys and removed destinations', async () => {
  names.mockResolvedValueOnce([legacy, sibling, own]);
  jest.mocked(AsyncStorage.multiGet).mockResolvedValueOnce([[own, 'mine'], [sibling, 'other'], [legacy, 'old']]);
  expect(await store.readScopedDrafts([row])).toEqual([{ ...row, text: 'mine' }]);
  expect(AsyncStorage.multiGet).toHaveBeenCalledWith([own]);
});
