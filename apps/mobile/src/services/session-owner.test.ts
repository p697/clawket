import type { BackendKind } from '@clawket/agent-protocol';
import type { ConnectionRuntimeSnapshot, RosterConnectionGroup } from '../connection';
import { findSessionOwners, isRosterSettling } from './session-owner';

type Agents = Record<string, { main?: string; sessions?: string[] }>;

/** One connection as the roster holds it. The first Agent is the main one. */
function group(id: string, backendKind: BackendKind, agents: Agents, source = 'live'): RosterConnectionGroup {
  return {
    connection: { id, backendKind },
    source,
    agents: Object.entries(agents).map(([agentId, { main = `agent:${agentId}:main`, sessions = [] }], index) => ({
      agent: { connectionId: id, agentId, mainSessionKey: main, isMain: index === 0 },
      sessions: sessions.map((key) => ({ key, agentId, connectionId: id })),
    })),
  } as unknown as RosterConnectionGroup;
}
const owner = (connectionId: string, agentId: string, sessionKey: string) => ({ connectionId, agentId, sessionKey });

describe('findSessionOwners', () => {
  const home = group('home', 'openclaw', { main: { sessions: ['agent:main:chat-1'] }, writer: {} });
  const office = group('office', 'openclaw', { main: { sessions: ['agent:main:chat-2'] } }, 'cache');
  const hermes = group('hermes', 'hermes', { hermes: { main: 'main', sessions: ['20261225_abc'] } });
  const codex = group('codex', 'codex', { project: { main: 'codex:project', sessions: ['codex:thread'] } }, 'watch');
  const roster = [home, office, hermes, codex];

  it.each([
    ['agent:main:chat-1', owner('home', 'main', 'agent:main:chat-1')],
    ['agent:main:chat-2', owner('office', 'main', 'agent:main:chat-2')],
    ['agent:writer:main', owner('home', 'writer', 'agent:writer:main')],
    ['agent:writer:not-listed', owner('home', 'writer', 'agent:writer:not-listed')],
    ['20261225_abc', owner('hermes', 'hermes', '20261225_abc')],
    ['codex:thread', owner('codex', 'project', 'codex:thread')],
  ])('finds the one connection of %s', (key, expected) => {
    expect(findSessionOwners(roster, key)).toEqual([expected]);
  });

  it('finds several, and never picks one', () => {
    const connections = (key: string) => findSessionOwners(roster, key).map(({ connectionId }) => connectionId);
    expect(connections('agent:main:main')).toEqual(['home', 'office']);
    expect(connections('agent:main:not-listed')).toEqual(['home', 'office']);
    expect(connections('main')).toEqual(['home', 'office', 'hermes']);
  });

  it('finds none', () => {
    for (const key of ['codex:other', 'agent:stranger:main', 'agent:', '']) expect(findSessionOwners(roster, key)).toEqual([]);
    expect(findSessionOwners([], 'agent:main:main')).toEqual([]);
  });

  it('takes a short main key for the main conversation of OpenClaw', () => {
    expect(findSessionOwners([home], 'main')).toEqual([owner('home', 'main', 'agent:main:main')]);
    expect(findSessionOwners([codex], 'main')).toEqual([]);
    // Hermes has a conversation of that name, but no Agent `main`.
    expect(findSessionOwners([hermes], 'agent:main:main')).toEqual([]);
  });

  it('does not take an unlisted conversation for its own while another Gateway is unknown', () => {
    const unknown = group('new', 'openclaw', {}, 'cache');
    expect(findSessionOwners([home, unknown], 'agent:writer:not-listed')).toEqual([]);
    expect(findSessionOwners([home, unknown], 'agent:main:chat-1')).toEqual([owner('home', 'main', 'agent:main:chat-1')]);
  });

  it('prefers the Agent the key names within a connection', () => {
    const shared = group('home', 'openclaw', { main: { sessions: ['agent:writer:x'] }, writer: { sessions: ['agent:writer:x'] } });
    expect(findSessionOwners([shared], 'agent:writer:x')).toEqual([owner('home', 'writer', 'agent:writer:x')]);
  });
});

describe('isRosterSettling', () => {
  const settling = (change: Partial<ConnectionRuntimeSnapshot>, source = 'cache') => isRosterSettling({
    activeConnectionId: 'home', activeState: 'connecting', error: null, pausedConnectionIds: [],
    roster: [group('home', 'openclaw', { main: {} }, source)], ...change,
  });

  it('lasts from the start until the list has arrived', () => {
    expect((['idle', 'connecting', 'handshaking', 'ready'] as const).map((activeState) => settling({ activeState }))).toEqual([true, true, true, true]);
    expect(settling({ activeState: 'ready' }, 'live')).toBe(false);
  });

  it('ends with every failure, and never starts without a connection to wait for', () => {
    for (const activeState of ['reconnecting', 'offline', 'error'] as const) expect(settling({ activeState })).toBe(false);
    expect(settling({ activeState: 'ready', error: { operation: 'roster' } as ConnectionRuntimeSnapshot['error'] })).toBe(false);
    expect(settling({ activeState: 'idle', pausedConnectionIds: ['home'] })).toBe(false);
    expect(settling({ activeState: 'idle', activeConnectionId: null })).toBe(false);
  });
});
