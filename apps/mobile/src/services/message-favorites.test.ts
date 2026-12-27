import AsyncStorage from '@react-native-async-storage/async-storage';
import { MessageFavoritesService } from './message-favorites';
import type { UiMessage } from '../types/chat';

let store: Record<string, string> = {};

function makeMessage(overrides: Partial<UiMessage> = {}): UiMessage {
  return {
    id: 'msg-1',
    role: 'assistant',
    text: 'Hello world',
    timestampMs: 1700000000000,
    ...overrides,
  };
}

beforeEach(() => {
  store = {};
  (AsyncStorage.getItem as jest.Mock).mockImplementation((key: string) =>
    Promise.resolve(store[key] ?? null),
  );
  (AsyncStorage.multiGet as jest.Mock).mockImplementation((keys: string[]) =>
    Promise.resolve(keys.map((key) => [key, store[key] ?? null])),
  );
  (AsyncStorage.setItem as jest.Mock).mockImplementation(
    (key: string, value: string) => {
      store[key] = value;
      return Promise.resolve();
    },
  );
  (AsyncStorage.removeItem as jest.Mock).mockImplementation((key: string) => {
    delete store[key];
    return Promise.resolve();
  });
  (AsyncStorage.multiRemove as jest.Mock).mockImplementation((keys: string[]) => {
    for (const key of keys) delete store[key];
    return Promise.resolve();
  });
});

describe('MessageFavoritesService', () => {
  it('stores a favorited message in its own index branch', async () => {
    const result = await MessageFavoritesService.toggleFavorite({
      gatewayConfigId: 'gw1',
      agentId: 'agent1',
      agentName: 'Agent',
      sessionKey: 'agent:agent1:main',
      message: makeMessage(),
    });

    expect(result.favorited).toBe(true);
    await expect(MessageFavoritesService.listFavorites()).resolves.toMatchObject([
      {
        favoriteKey: result.favoriteKey,
        gatewayConfigId: 'gw1',
        agentId: 'agent1',
        messageId: 'msg-1',
      },
    ]);
  });

  it('toggles an existing favorite off', async () => {
    const params = {
      gatewayConfigId: 'gw1',
      agentId: 'agent1',
      sessionKey: 'agent:agent1:main',
      message: makeMessage(),
    };

    await MessageFavoritesService.toggleFavorite(params);
    const result = await MessageFavoritesService.toggleFavorite(params);

    expect(result.favorited).toBe(false);
    await expect(MessageFavoritesService.listFavorites()).resolves.toEqual([]);
  });

  it('returns an O(1)-friendly key set for render-time checks', async () => {
    const first = await MessageFavoritesService.toggleFavorite({
      gatewayConfigId: 'gw1',
      agentId: 'agent1',
      sessionKey: 'agent:agent1:main',
      message: makeMessage({ id: 'msg-1' }),
    });
    await MessageFavoritesService.toggleFavorite({
      gatewayConfigId: 'gw1',
      agentId: 'agent1',
      sessionKey: 'agent:agent1:main',
      message: makeMessage({ id: 'msg-2', text: 'Second message' }),
    });

    const keySet = await MessageFavoritesService.getFavoriteKeySet();
    expect(keySet.has(first.favoriteKey)).toBe(true);
    expect(keySet.size).toBe(2);
  });

  it('reads a single favorite by key', async () => {
    const created = await MessageFavoritesService.toggleFavorite({
      gatewayConfigId: 'gw1',
      agentId: 'agent1',
      sessionKey: 'agent:agent1:main',
      message: makeMessage({ id: 'msg-9', text: '# Heading' }),
    });

    await expect(
      MessageFavoritesService.getFavoriteByKey(created.favoriteKey),
    ).resolves.toMatchObject({
      favoriteKey: created.favoriteKey,
      messageId: 'msg-9',
      text: '# Heading',
    });
  });
});

it('keeps 3.x metadata on repeated saves and never removes another account’s copy', async () => {
  const native = { gatewayConfigId: 'a', agentId: 'writer', sessionKey: 'same', message: makeMessage({ modelLabel: 'old' }) };
  const page = { ...native, message: makeMessage({ timestampMs: undefined }) };
  await MessageFavoritesService.toggleFavorite(native);
  await MessageFavoritesService.setReply({ ...page, gatewayConfigId: 'b' }, true);
  await Promise.all([true, true].map(on => MessageFavoritesService.setReply(page, on)));
  const saved = await MessageFavoritesService.listFavorites();
  expect(saved).toHaveLength(2);
  expect(saved.find(row => row.gatewayConfigId === 'a')).toMatchObject({ modelLabel: 'old', timestampMs: 1700000000000 });
  await Promise.all([false, false].map(on => MessageFavoritesService.setReply(page, on)));
  expect(await MessageFavoritesService.listFavorites()).toMatchObject([{ gatewayConfigId: 'b' }]);
});

it('unfavorites a page entry from the original Thread when its timestamp and model are now known', async () => {
  const page = { gatewayConfigId: 'a', agentId: 'writer', sessionKey: 'same', message: makeMessage({ timestampMs: undefined }) };
  await MessageFavoritesService.setReply(page, true);
  const removed = await MessageFavoritesService.toggleFavorite({ ...page, message: makeMessage({ modelLabel: 'model' }) });
  expect(removed.favorited).toBe(false);
  expect(await MessageFavoritesService.listFavorites()).toEqual([]);
});
