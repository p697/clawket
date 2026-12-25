import AsyncStorage from '@react-native-async-storage/async-storage';
import { itemKey, type Access } from '@clawket/inbox';

import { startOn } from '../chat/__fixtures__/memory-send-disk';
import { flush, session } from '../connection/__fixtures__/live-connections';
import { ChatCacheService } from '../services/chat-cache';
import type { UiMessage } from '../types/chat';
import { fakeTime } from './__fixtures__/sources';
import { MAIN, T0, why, writing } from './__fixtures__/writing';
import { sourceIdOf } from './index';

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));

beforeEach(async () => {
  await AsyncStorage.clear();
  startOn(null);
  fakeTime();
  jest.setSystemTime(T0);
});
afterEach(() => jest.useRealTimers());

const SOURCE = sourceIdOf('alpha');
const message = (id: string, role: UiMessage['role'], text: string, at: number): UiMessage => ({ id, role, text, timestampMs: at });
const save = (sessionKey: string, messages: UiMessage[], gatewayConfigId = 'alpha') => ChatCacheService.saveMessages({ gatewayConfigId, agentId: 'main', sessionKey }, messages);

/** Two conversations besides the main one, each with something about boats. */
async function finding(access?: Access) {
  const world = await writing('openclaw', { isOpen: false });
  if (access) world.sources.surround({ access });
  world.adapter.emitSessions([
    session('alpha'),
    session('alpha', { key: 'plans', kind: 'direct', title: 'Boat plans', updatedAt: T0 - 50 }),
    session('alpha', { key: 'other', kind: 'direct', title: 'Something else', updatedAt: T0 - 60 }),
  ]);
  await flush(300);
  await save(MAIN, [message('m1', 'user', 'A BOAT (red) for the lake', T0 - 100), message('m2', 'assistant', 'Which lake?', T0 - 90)]);
  await save('plans', [message('p1', 'assistant', `${'word '.repeat(60)}the **boat** is ready`, T0 - 80), message('p2', 'system', 'boat notice', T0 - 70)]);
  await save('other', [message('o1', 'user', 'no boat here', T0 - 40)]);
  await save('elsewhere', [message('e1', 'user', 'a boat of another computer', T0)], 'beta');
  await save('removed', [message('r1', 'user', 'a boat nobody lists', T0)]);
  const find = (text: string, more: object = {}) => world.source.ask('find', { text, ...more });
  const shown = async (text: string, more: object = {}) => (await find(text, more)).hits.map(({ at, item, text: line }) => [item.key, T0 - at!, line]);
  return { ...world, find, shown };
}

describe('looking for words', () => {
  it('finds titles and saved messages of this computer, the newest first', async () => {
    const { adapter, done, find, shown } = await finding();
    adapter.contacts.splice(0);
    expect(await shown(' boat ')).toEqual([
      ['openclaw:other', 40, 'no boat here'],
      ['openclaw:plans', 50, 'alpha preview'],
      ['openclaw:plans', 80, expect.stringMatching(/^….*boat is ready$/)],
      [`openclaw:${MAIN}`, 100, 'A BOAT (red) for the lake'],
    ]);
    expect(await shown('boat (red)')).toEqual([[`openclaw:${MAIN}`, 100, 'A BOAT (red) for the lake']]);
    expect(await shown('boat', { key: 'openclaw:plans' })).toMatchObject([['openclaw:plans', 80, expect.any(String)]]);
    expect(await find('boat')).toMatchObject({ partial: true });
    expect(await find('zeppelin')).toEqual({ hits: [], partial: true });
    expect(await find('  ')).toEqual({ hits: [], partial: true });
    expect(await find('boat', { agent: 'codex' })).toEqual({ hits: [], partial: true });
    expect(await why(find('boat', { key: 'openclaw:removed' }))).toEqual({ say: 'route.gone' });
    // It asks no computer for anything.
    expect(adapter.contacts).toEqual([]);
    await done();
  });

  it('finds nothing in a conversation the account may not open, and does not say so', async () => {
    const { done, find, shown } = await finding({ full: false, canAdd: false, rules: [{ source: SOURCE, keys: [itemKey(SOURCE, 'openclaw:other')], level: 'open' }] });
    expect(await shown('boat')).toEqual([['openclaw:other', 40, 'no boat here']]);
    expect(await why(find('boat', { key: 'openclaw:plans' }))).toEqual({ say: 'error.locked' });
    await done();
  });

  it('finds the name, but no word, of one it may only look into', async () => {
    const { done, find, shown } = await finding({ full: false, canAdd: false, rules: [{ source: SOURCE, main: true, level: 'open' }, { source: SOURCE, level: 'preview' }] });
    expect(await shown('boat')).toEqual([['openclaw:plans', 50, 'alpha preview'], [`openclaw:${MAIN}`, 100, 'A BOAT (red) for the lake']]);
    expect(await why(find('boat', { key: 'openclaw:plans' }))).toEqual({ say: 'error.locked' });
    await done();
  });

  it('shows nothing of a conversation that was locked while it looked', async () => {
    const { done, find, sources } = await finding();
    const asked = find('boat');
    sources.surround({ access: { full: false, canAdd: false, rules: [{ source: SOURCE, main: true, level: 'open' }] } });
    expect((await asked).hits.map(({ item }) => item.key)).toEqual([`openclaw:${MAIN}`]);
    await done();
  });

  it('goes on where the page before ended', async () => {
    const { done, find } = await finding();
    await save('other', Array.from({ length: 120 }, (_, n) => message(`o${n}`, 'user', `boat ${n}`, T0 - 1_000 - Math.floor(n / 3))));
    const texts: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await find('boat', { key: 'openclaw:other', ...(cursor ? { cursor } : {}) });
      texts.push(...page.hits.map(({ text }) => text));
      cursor = page.cursor;
      pages += 1;
    } while (cursor && pages < 9);
    expect([pages, texts.length, new Set(texts).size]).toEqual([3, 120, 120]);
    await done();
  });
});
