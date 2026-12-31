import type { Item } from '@clawket/inbox';
import { homeItem } from '../screens/Roster/home-fixture';
import { sourceIdOf } from '../inbox-source/ids';
import { computerChats, faceOf, nativePrints } from './face';

const openclaw = { id: 'one', backendKind: 'openclaw' } as const;
const codex = { id: 'two', backendKind: 'codex' } as const;

test('the root follows what is paired, and the last launch until that is known', () => {
  const base = { demo: false, hasPage: true };
  expect(faceOf({ ...base, connections: [openclaw, codex] })).toBe('home');
  expect(faceOf({ ...base, connections: [codex] })).toBe('chats');
  expect(faceOf({ ...base, connections: [] })).toBe('chats');
  expect(faceOf({ ...base, connections: [codex], demo: true })).toBe('chats');
  expect(faceOf({ ...base, remembered: 'home' })).toBe('home');
  expect(faceOf(base)).toBeUndefined();
  const old = { demo: false, hasPage: false };
  expect(faceOf({ ...old, connections: [openclaw] })).toBe('home');
  expect(faceOf({ ...old, connections: [openclaw, codex] })).toBe('list');
  expect(faceOf({ ...old, connections: [codex] })).toBe('list');
  expect(faceOf({ ...old, remembered: 'chats' })).toBeUndefined();
});

describe('the line for the chats on the computers', () => {
  const link = { id: 'l0001020304050607' };
  const print = 'fingerprint';
  const prints = new Map([[sourceIdOf('one'), print]]);
  const item = (agent: string, at: number) => homeItem('main', { agent, at } as Partial<Item>);
  const listOf = (agents: string[], replaces: { agent: string; fp: string }[], items: Item[]) => ({
    list: (id: string) => id === link.id ? { items, host: { agents: agents.map((name) => ({ id: name })), replaces } } as never : undefined,
  });

  test('an upgraded assistant alone makes no line, and never adds to one', () => {
    const replaces = [{ agent: 'openclaw', fp: print }];
    const base = { connections: [openclaw], links: [link], mine: 0, prints };
    expect(computerChats({ ...base, store: listOf(['openclaw'], replaces, [item('openclaw', 9)]) })).toBeUndefined();
    expect(computerChats({ ...base, mine: 2, store: listOf(['openclaw', 'codex'], replaces, [item('openclaw', 9), item('codex', 5)]) }))
      .toEqual({ agents: ['codex'], waiting: 2, lastAt: 5 });
    // The fingerprints take a moment. It must not appear and vanish.
    expect(computerChats({ ...base, prints: undefined, store: listOf(['openclaw'], replaces, []) })).toBeUndefined();
  });

  test('a computer that has just been paired and a 3.x pairing both count', () => {
    const store = { list: () => undefined };
    expect(computerChats({ connections: [], links: [link], mine: 0, prints, store })).toEqual({ agents: [], waiting: 0, lastAt: null });
    expect(computerChats({ connections: [openclaw, codex], links: [], mine: 1, prints, store })).toEqual({ agents: ['codex'], waiting: 1, lastAt: null });
    expect(computerChats({ connections: [openclaw], links: [], mine: 0, prints, store })).toBeUndefined();
  });

  test('only the fingerprints of assistants are kept from the page', () => {
    const all = new Map([[sourceIdOf('one'), print], [sourceIdOf('two'), 'coding']]);
    expect(nativePrints([openclaw, codex], all)).toEqual([print]);
    expect(nativePrints([openclaw], undefined)).toEqual([]);
  });
});
