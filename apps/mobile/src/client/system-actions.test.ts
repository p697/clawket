import { answer } from './system-actions';

const mockOpen = jest.fn();
jest.mock('expo-haptics', () => ({}));
jest.mock('expo-clipboard', () => ({}));
jest.mock('expo-file-system', () => ({
  File: function (path: string) {
    mockOpen(path);
    return { type: 'image/png', exists: true, size: 5, base64: async () => 'YWJj' };
  },
}));

const request = { v: 1, run: 'a', ask: 'w', t: 'wallpaper', id: 'current' } as const;

it.each(['background-123.png', 'file:///old-container/chat-appearance/background-123.png'])(
  'loads a stored photo from the new app container for %s', async (path) => {
    const send = jest.fn();
    await answer(request, send, path);
    expect(mockOpen).toHaveBeenLastCalledWith('file:///documents/chat-appearance/background-123.png');
    expect(send).toHaveBeenCalledWith({ t: 'answer', ask: 'w', ok: true, r: { data: 'YWJj', mime: 'image/png' } });
  },
);

it('never treats a page-provided name as a local path', async () => {
  mockOpen.mockClear();
  const send = jest.fn();
  await answer({ ...request, id: '../other.png' }, send, 'background-123.png');
  await answer(request, send);
  expect(mockOpen).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ ok: false, code: 'unsupported' }));
});
