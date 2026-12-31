import { homeItem, homeRow } from './home-fixture';
import { buildHomeRows, homeMood, homeTarget, type AssistantFacts } from './home-model';

const labels = new Map([['desk', 'Desk'], ['attic', 'Attic'], ['cellar', 'Cellar']]);
const facts = (...entries: [string, AssistantFacts][]) => new Map(entries);
const asks = { state: 'ask', mine: true } as const;

test('whoever asks comes first, with the question in place of the last words and its own conversation behind the tap', () => {
  const rows = [homeRow('a'), homeRow('b', { unreadCount: 2 }), homeRow('c')];
  const known = facts(['desk', { items: [
    homeItem('b', asks), homeItem('b', { ...asks, at: 2_000, line: 'Now?' }, 'agent:b:side'), homeItem('c', { state: 'run' }),
  ] }]);
  const home = buildHomeRows(rows, known, labels);
  expect(home.map(({ key }) => key)).toEqual(['b', 'a', 'c']);
  expect(home[0]).toMatchObject({ asking: { line: 'Now?' }, unseen: false, working: false });
  expect(homeTarget(home[0]!).sessionKey).toBe('agent:b:side');
  expect(homeTarget(home[1]!).sessionKey).toBe('agent:a:main');
  expect(home[2]).toMatchObject({ working: true });
  expect(homeMood(home, known, true)).toEqual({ kind: 'asking', name: 'b', count: 1 });
  expect(homeMood(home, known, false)).toEqual({ kind: 'offline' });
});

test('a conversation kept on home stays under its assistant and asks for itself', () => {
  const kept = homeRow('kept', { kind: 'pinned_session', agentId: 'a', sessionKey: 'agent:a:trip', name: 'Trip', avatarName: 'a' });
  const known = facts(['desk', { items: [homeItem('a', asks, 'agent:a:trip')] }]);
  const home = buildHomeRows([homeRow('b'), homeRow('a'), kept], known, labels);
  expect(home.map(({ key, asking }) => [key, !!asking])).toEqual([['a', false], ['kept', true], ['b', false]]);
  expect(homeMood(home, known, true)).toEqual({ kind: 'asking', name: 'a', count: 1 });
});

test.each([
  ['away', { absence: 'away', faded: true }], ['paused', { absence: 'paused', faded: true }], ['needs-you', { absence: 'need', faded: true }],
  // The title says it for all of them.
  ['net', { absence: undefined, faded: true }], ['starting', { absence: undefined, faded: false }],
] as const)('a connection that is %s keeps the last words and forgets what was going on', (down, expected) => {
  const known = facts(['desk', { items: [homeItem('a', asks), homeItem('b', { state: 'run' })], down }]);
  const home = buildHomeRows([homeRow('a'), homeRow('b')], known, labels);
  for (const { absence, asking, faded, working } of home) expect({ absence, asking, faded, working }).toEqual({ ...expected, asking: undefined, working: false });
  expect(homeMood(home, known, true).kind).toBe(expected.faded ? 'away' : 'quiet');
});

test('a locked assistant says nothing about its conversations', () => {
  const known = facts(['desk', { items: [homeItem('a', asks)], down: 'away' }]);
  const [row] = buildHomeRows([homeRow('a', { locked: true, unreadCount: 3 })], known, labels);
  expect(row).toMatchObject({ unseen: false, working: false });
  expect(row).not.toHaveProperty('asking');
  expect(row).not.toHaveProperty('absence');
});

test('the source is named only when it tells two assistants apart', () => {
  const none = new Map<string, AssistantFacts>();
  const sources = (...rows: Parameters<typeof homeRow>[]) => buildHomeRows(rows.map((row) => homeRow(...row)), none, labels).map(({ source }) => source);
  expect(sources(['a'], ['b'])).toEqual([undefined, undefined]);
  expect(sources(['a'], ['b', { connectionId: 'attic', backendKind: 'hermes' }])).toEqual(['OpenClaw', 'Hermes']);
  expect(sources(['a'], ['b', { connectionId: 'attic' }], ['Hermes', { connectionId: 'cellar', backendKind: 'hermes' }])).toEqual(['Desk', 'Attic', undefined]);
});

test('the cat knows who is busy and who got stuck', () => {
  const rows = [homeRow('a'), homeRow('b')];
  const mood = (...items: AssistantFacts['items']) => {
    const known = facts(['desk', { items }]);
    return homeMood(buildHomeRows(rows, known, labels), known, true);
  };
  expect(mood()).toEqual({ kind: 'quiet' });
  expect(mood(homeItem('a', { state: 'run' }))).toEqual({ kind: 'working', name: 'a' });
  expect(mood(homeItem('a', { state: 'run' }), homeItem('b', { state: 'stuck', mine: true }))).toEqual({ kind: 'stuck', name: 'b' });
});
