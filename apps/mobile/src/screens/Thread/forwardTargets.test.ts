import type { SessionDescriptor } from '@clawket/agent-protocol';
import type { ConnectionRuntimeSnapshot, RosterConnectionGroup } from '../../connection';
import { inboxSessionNumber } from '../Roster/inbox';
import { forwardChats, forwardReview, matchForwardTargets, sameChat, type ChatAccess } from './forwardTargets';

const access: ChatAccess = { canAccessAgent: () => true, fullHistory: true, manualSessions: [] };
const source = { connectionId: 'local', agentId: 'main', sessionKey: 'main' };

function group(id: string, state: RosterConnectionGroup['source'], extra?: Partial<SessionDescriptor>): RosterConnectionGroup {
  const session: SessionDescriptor = {
    connectionId: id, agentId: 'main', key: 'main', kind: 'main', sessionId: 'original',
    title: 'Studio', updatedAt: 100, hasActiveRun: false, preview: 'private preview',
    allowedActions: { rename: true, reset: true, delete: true, pin: true }, ...extra,
  };
  return {
    connection: { id, backendKind: 'openclaw', transportKind: 'relay', label: 'Desk', createdAt: 100, isFreeSlot: true },
    source: state, syncedAt: 1,
    agents: [{
      agent: { connectionId: id, agentId: 'main', name: 'Kite', isMain: true, mainSessionKey: 'main' },
      sessions: [session], lastActivityAt: 100, unreadCount: 0, hasUnread: false, attentionCount: 0, attention: null,
    }], unreadCount: 0, attentionCount: 0, lastActivityAt: 100,
  };
}

function snapshot(...others: RosterConnectionGroup[]): ConnectionRuntimeSnapshot {
  const current = group('local', 'live');
  return {
    initialized: true, switching: false, error: null, activeConnectionId: 'local', activeState: 'ready',
    activeAdapter: { state: 'ready', capabilities: { chat: true }, connection: current.connection },
    connections: [current, ...others].map(item => item.connection),
    watchedConnections: others.map(({ connection }) => ({
      connectionId: connection.id, chat: true, nativeBranch: true, questions: true, approvals: true,
    })),
    roster: [current, ...others],
  } as unknown as ConnectionRuntimeSnapshot;
}

function forwardTargets(state: ConnectionRuntimeSnapshot, access: ChatAccess, from: typeof source) {
  return forwardReview(state, access, from)?.targets ?? [];
}

it('distinguishes ambiguous sources by product and number without adding a private name', () => {
  const east = group('east', 'watch'), west = group('west', 'watch');
  const projected = group('local', 'live', {
    project: { id: 'local-secret', path: '/private/market', available: true, name: 'Market' },
  });
  const state = { ...snapshot(east, west), roster: [east, projected, west] };
  const review = forwardReview(state, access, source);
  expect(review?.chat).toBe('OpenClaw #2 · Kite');
  expect(review?.project).toBe('Market');
  expect(forwardReview({ ...state, roster: [west, east, projected] }, access, source)?.chat).toBe(review?.chat);
  const restricted = forwardReview(state, { ...access, canAccessAgent: id => id === 'local' }, source);
  expect(restricted?.chat).toBe('Kite');
  expect(restricted?.project).toBeUndefined();
  expect(forwardReview(state, access, { ...source, connectionId: 'east' })).toBeUndefined();
});

it('keeps identically named live chats on different computers distinct without indexing message bodies', () => {
  const a = group('east', 'watch'), b = group('west', 'watch', { updatedAt: 300 });
  const choices = forwardTargets(snapshot(a, b), access, source);
  expect(choices.map(choice => choice.connectionId)).toEqual(['west', 'east']);
  expect(choices.map(choice => choice.titleNumber)).toEqual([3, 1]);
  expect(matchForwardTargets(choices, 'Kite #3')).toEqual([choices[0]]);
  expect(matchForwardTargets(choices, 'desk KIte')).toHaveLength(2);
  expect(matchForwardTargets(choices, 'private')).toEqual([]);
  expect(JSON.stringify(choices)).not.toContain('private preview');
  const reordered = forwardTargets(snapshot(group('east', 'watch', { updatedAt: 400 }), b), access, source);
  expect(reordered[0]?.identity).toBe(choices[1]?.identity);
  expect(reordered[0]?.titleNumber).toBe(choices[1]?.titleNumber);
  expect(reordered[0]?.description).toBe(choices[1]?.description);
  expect(sameChat(choices[0]!, source)).toBe(false);
});

it('shows the exact inbox number and plain preview for two same-titled chats with one Agent', () => {
  const host = group('east', 'watch');
  const agent = host.agents[0]!;
  const weekend = (day: string, preview: string, updatedAt: number): SessionDescriptor => ({
    ...agent.sessions[0]!, key: 'agent:main:direct:' + day, kind: 'direct', title: 'Market', sessionId: day, preview, updatedAt,
  });
  const saturday = weekend('sat', '**Saturday** 14 stalls', 200);
  const sunday = weekend('sun', '[Sunday](https://example.com/hidden) 8 stalls', 300);
  const chats = (sessions: SessionDescriptor[]) => forwardTargets(
    snapshot({ ...host, agents: [{ ...agent, sessions }] }), access, source);
  const targets = chats([saturday, sunday]);
  expect(targets.map(choice => choice.preview)).toEqual(['Sunday 8 stalls', 'Saturday 14 stalls']);
  expect(targets[0]?.titleNumber).toBe(2);
  expect(targets[0]?.description).toContain('Kite #1');
  expect(targets[0]?.description).not.toContain('#2');
  expect(matchForwardTargets(targets, 'kite market sunday #2')).toEqual([targets[0]]);
  expect(matchForwardTargets(targets, 'hidden')).toEqual([]);
  expect(chats([sunday, { ...saturday, updatedAt: 400 }])[1]?.titleNumber).toBe(2);
  expect(matchForwardTargets(chats([sunday]), 'Sunday')).toEqual([]);
});

it('separates recipients even when a private path and a route key both fall back to a product name', () => {
  const host = group('east', 'watch');
  const agent = host.agents[0]!;
  const sessions: SessionDescriptor[] = ['desk1', 'desk2'].map((key, index) => ({
    ...agent.sessions[0]!, kind: 'direct', title: index ? '/private/second' : key, key, sessionId: key,
    preview: index ? 'Afternoon' : 'Morning', updatedAt: 200 + index,
  }));
  const owner = { ...agent, sessions };
  const state = snapshot({ ...host, agents: [owner] });
  const targets = forwardTargets(state, access, source);
  expect(targets.map(item => item.name)).toEqual(['OpenClaw', 'OpenClaw']);
  expect(targets[0]?.titleNumber).not.toEqual(targets[1]?.titleNumber);
  for (const target of targets) {
    expect(inboxSessionNumber(host.connection, owner, target.sessionKey)).toBe(target.titleNumber);
  }
  expect(matchForwardTargets(targets, 'OpenClaw Afternoon')).toEqual([targets[0]]);
  expect(matchForwardTargets(targets, 'private')).toEqual([]);
  expect(matchForwardTargets(targets, 'desk1')).toEqual([]);
});

it('identifies a recipient by backend across six identical names and revalidates it after activation', () => {
  const products = ['openclaw', 'hermes', 'codex', 'claude-code', 'pi', 'deepseek-harness'] as const;
  const others = products.map(backendKind => {
    const item = group('desk-' + backendKind, 'watch');
    return { ...item, connection: { ...item.connection, backendKind } };
  });
  const state = snapshot(...others);
  const choices = forwardTargets(state, access, source);
  expect(choices).toHaveLength(6);
  expect(new Set(choices.map(item => item.description)).size).toBe(6);
  const [hermes] = matchForwardTargets(choices, 'Hermes kite');
  expect(hermes?.connectionId).toBe('desk-hermes');
  expect(matchForwardTargets(choices, 'DeepSeek Harness')).toHaveLength(1);
  const target = others[1]!;
  const active = {
    ...state, activeConnectionId: 'desk-hermes',
    activeAdapter: { ...state.activeAdapter!, connection: target.connection },
    roster: [{ ...target, source: 'live' as const }], watchedConnections: [],
  };
  expect(forwardChats(active, access)[0]?.identity).toBe(hermes?.identity);
  expect(forwardChats({ ...active, activeAdapter: state.activeAdapter }, access)).toEqual([]);
  expect(forwardChats({ ...active, switching: true }, access)).toEqual([]);
  expect(forwardChats({ ...active, activePairingRequired: true }, access)).toEqual([]);
});

it('never offers the source, a cache, a paused watch, a locked Agent, or a read-only or archived session', () => {
  const set = snapshot(group('one', 'watch'), group('two', 'cache'), group('three', 'watch', { archived: true }),
    group('four', 'watch', { source: 'native', canContinue: false }), group('five', 'watch'));
  const restricted = { ...access, canAccessAgent: (id: string) => id !== 'one' };
  expect(forwardTargets({ ...set, watchedConnections: set.watchedConnections?.slice(0, -1) }, restricted, source)).toEqual([]);
  expect(forwardTargets(set, { ...access, canAccessAgent: id => id !== 'local' }, source)).toEqual([]);
  expect(forwardTargets({ ...set, switching: true }, access, source)).toEqual([]);
  expect(forwardTargets({ ...set, recovering: true }, access, source)).toEqual([]);
  expect(forwardTargets({ ...set, activeAdapter: null }, access, source)).toEqual([]);
});

it('binds the chosen chat to its physical session and the particular connection installation', () => {
  const target = group('east', 'watch');
  const identity = (input: RosterConnectionGroup) => forwardTargets(snapshot(input), access, source)[0]?.identity;
  expect(identity(target)).toBeDefined();
  expect(identity(group('east', 'watch', { sessionId: 'new' }))).not.toEqual(identity(target));
  expect(identity({ ...target, connection: { ...target.connection, createdAt: 999 } })).not.toEqual(identity(target));
  expect(forwardTargets(snapshot(target, target), access, source)).toEqual([]);
});

it('shares the ordinary free, manually opened and full-history boundaries', () => {
  const side = group('east', 'watch', { kind: 'direct', key: 'task', title: 'Field notes' });
  const state = snapshot(side);
  expect(forwardTargets(state, { ...access, fullHistory: false }, source)).toEqual([]);
  const paid = forwardTargets(state, access, source);
  expect(paid).toHaveLength(1);
  expect(forwardTargets(state, { ...access, fullHistory: false,
    manualSessions: [{ connectionId: 'east', agentId: 'main', key: 'task' }] }, source)).toEqual(paid);
});
