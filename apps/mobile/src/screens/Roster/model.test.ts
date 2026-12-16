import type {
  AgentDescriptor,
  ConnectionDescriptor,
  SessionDescriptor,
} from '@clawket/agent-protocol';
import type { RosterConnectionGroup } from '../../connection';
import {
  buildRosterRows,
  resolveRosterBackendMarks,
  resolveRosterLiveConnectionIds,
  resolveRosterPageState,
  rosterBackendAccessibilityName,
} from './model';

import { buildInbox, inboxSessionNumber } from './inbox';
import { numberedAgent, rosterAgentNumbers } from '../../chat/rosterLabels';

const actions = { rename: true, reset: true, delete: true, pin: true };

function connection(id: string): ConnectionDescriptor {
  return {
    id,
    backendKind: 'openclaw',
    transportKind: 'relay',
    label: id,
    createdAt: 1,
    isFreeSlot: id === 'one',
  };
}

function agent(connectionId: string, agentId: string): AgentDescriptor {
  return {
    connectionId,
    agentId,
    name: agentId === 'main' ? 'Main' : 'Builder',
    emoji: agentId === 'main' ? 'C' : undefined,
    isMain: agentId === 'main',
    mainSessionKey: `agent:${agentId}:main`,
  };
}

function session(
  connectionId: string,
  agentId: string,
  key: string,
  patch: Partial<SessionDescriptor> = {},
): SessionDescriptor {
  return {
    connectionId,
    agentId,
    key,
    kind: 'channel',
    title: 'General',
    channel: 'general',
    updatedAt: 100,
    preview: 'Latest work',
    hasActiveRun: false,
    attention: null,
    allowedActions: actions,
    ...patch,
  };
}

function group(id: string, source: 'live' | 'cache' = 'live'): RosterConnectionGroup {
  const main = agent(id, 'main');
  const builder = agent(id, 'builder');
  const mainSessions = [
    session(id, 'main', main.mainSessionKey, { kind: 'main', title: 'Main' }),
    session(id, 'main', 'agent:main:channel:general'),
  ];
  return {
    connection: connection(id),
    source,
    syncedAt: 100,
    agents: [
      {
        agent: main,
        sessions: mainSessions,
        preview: 'Main preview',
        lastActivityAt: 100,
        unreadCount: 2,
        hasUnread: true,
        attentionCount: 1,
        attention: 'approval',
      },
      {
        agent: builder,
        sessions: [session(id, 'builder', builder.mainSessionKey, { kind: 'main' })],
        lastActivityAt: 90,
        unreadCount: 0,
        hasUnread: false,
        attentionCount: 0,
        attention: null,
      },
    ],
    unreadCount: 2,
    attentionCount: 1,
    lastActivityAt: 100,
  };
}

describe('Roster model', () => {
  it('numbers equal visible Agent names once across snapshots, ignoring sort order and foreign entries', () => {
    const a = group('one');
    const b = group('two');
    const numberFor = rosterAgentNumbers([b, { ...a, connection: connection('foreign') }, a, group('one', 'cache')]);
    expect(numberFor('foreign', 'main')).toBeUndefined();
    expect(numberFor('one', 'main')).toBe(1);
    expect(numberFor('two', 'main')).toBe(2);
    expect(numberFor('two', 'builder')).toBe(2);
    expect(numberedAgent('Main', numberFor('two', 'main'))).toBe('Main #2');
    expect(numberedAgent('Main', rosterAgentNumbers([b])('two', 'main'))).toBe('Main');
  });

  it('labels separate conversations with the same title on the same Agent without exposing a session key', () => {
    const source = group('one');
    const chats = ['hidden-b', 'hidden-a'].map(key => session('one', 'main', key, { title: 'Market', kind: 'direct' }));
    const base = { ...source, agents: [{ ...source.agents[0]!, sessions: chats }] };
    const inbox = buildInbox([base], {
      readyConnectionId: 'one', fullHistory: true, questions: true, approvals: true, nativeBranch: false,
    });
    expect(inbox.chats.find(row => row.sessionKey === 'hidden-b')?.recipient).toBe('#2 · Main');
    expect(inbox.chats.find(row => row.sessionKey === 'hidden-a')?.recipient).toBe('#1 · Main');
    const owner = { ...base.agents[0]!, sessions: [
      session('one', 'main', 'archived', { title: 'Market', archived: true }),
      session('one', 'main', 'foreign', { title: 'Market', connectionId: 'other' }),
      ...chats, ...chats,
    ] };
    for (const row of inbox.chats) {
      expect(inboxSessionNumber(source.connection, owner, row.sessionKey)).toBe(row.recipientOrdinal);
    }
    expect(inboxSessionNumber(source.connection, owner, 'archived')).toBeUndefined();
    expect(inboxSessionNumber(source.connection, owner, 'foreign')).toBeUndefined();
  });

  it('keeps pinned sessions with their Agent while interleaving connections by activity', () => {
    const cachedSource = group('two', 'cache');
    const cachedGroup: RosterConnectionGroup = {
      ...cachedSource,
      agents: cachedSource.agents.map((summary, index) => index === 0
        ? {
            ...summary,
            sessions: summary.sessions.map((entry) => ({
              ...entry,
              hasActiveRun: true,
            })),
          }
        : summary),
    };
    const rows = buildRosterRows([group('one'), cachedGroup], {
      pinnedSessionKeys: {
        'one:main': ['agent:main:channel:general'],
        'two:main': ['agent:main:channel:general'],
      },
    });

    expect(rows.map((row) => row.key)).toEqual([
      'agent:one:main',
      'session:one:agent:main:channel:general',
      'agent:two:main',
      'session:two:agent:main:channel:general',
      'agent:one:builder',
      'agent:two:builder',
    ]);
    expect(rows[1]).toMatchObject({
      // The conversation's own title; the platform is the avatar badge, not the name.
      name: 'General',
      kind: 'pinned_session',
      avatarName: 'Main',
      emoji: 'C',
      sessionKind: 'channel',
      // The conversation badge glyph comes from the platform and project.
      sessionChannel: 'general',
    });
    expect(rows[1]).not.toHaveProperty('sessionProject');
    expect(rows.filter((row) => row.connectionId === 'two').every((row) => (
      row.cached
      && row.syncedAt === 100
      && row.unreadCount === 0
      && row.attention === null
      && row.working === false
    ))).toBe(true);
  });

  it('names a conversation on home by its title and falls back to the channel only when untitled', () => {
    const titled = group('one');
    const untitled: RosterConnectionGroup = {
      ...group('two'),
      agents: group('two').agents.map((summary, index) => index === 0 ? {
        ...summary,
        sessions: summary.sessions.map((entry) => entry.kind === 'channel'
          ? { ...entry, title: entry.key, channel: 'slack' }
          : entry),
      } : summary),
    };
    const rows = buildRosterRows([titled, untitled], {
      pinnedSessionKeys: {
        'one:main': ['agent:main:channel:general'],
        'two:main': ['agent:main:channel:general'],
      },
    });
    expect(rows.find((row) => row.key === 'session:one:agent:main:channel:general')?.name).toBe('General');
    expect(rows.find((row) => row.key === 'session:two:agent:main:channel:general')).toMatchObject({
      name: '#slack',
      sessionChannel: 'slack',
    });
  });

  it('pins an Agent above newer Agents on other connections', () => {
    const rows = buildRosterRows([group('one'), group('two')], {
      agentPreferences: { 'two:builder': { agentPinned: true } },
    });
    expect(rows[0]).toMatchObject({ connectionId: 'two', agentId: 'builder', agentPinned: true });
    expect(rows.map((row) => `${row.connectionId}:${row.agentId}`)).toEqual([
      'two:builder', 'one:main', 'two:main', 'one:builder',
    ]);
  });

  it('uses live work phases even before a session list snapshot catches up', () => {
    const rows = buildRosterRows([group('one'), group('two'), group('cached', 'cache')], {
      runActivities: [
        { connectionId: 'one', sessionKey: 'agent:main:main', runId: 'r1', phase: 'tool' },
        { connectionId: 'cached', sessionKey: 'agent:main:main', runId: 'r2', phase: 'thinking' },
      ],
    });
    expect(rows.find((row) => row.connectionId === 'one' && row.agentId === 'main')).toMatchObject({ working: true, activity: 'tool' });
    expect(rows.filter((row) => row.connectionId !== 'one').every((row) => !row.working)).toBe(true);
  });

  it('locks inaccessible Agents and their pinned sessions without hiding them', () => {
    const rows = buildRosterRows([group('one')], {
      pinnedSessionKeys: { 'one:main': ['agent:main:channel:general'] },
      canAccessAgent: (_connectionId, agentId) => agentId === 'main',
    });

    expect(rows.find((row) => row.agentId === 'main')?.locked).toBe(false);
    expect(rows.find((row) => row.agentId === 'builder')?.locked).toBe(true);
  });

  it('lifts locally pinned Agents and otherwise keeps the registry activity order', () => {
    const source = group('one');
    const builder = source.agents[1];
    // Registry order is by human activity; `quiet` is the most recent but has
    // no unread or attention, `main` has both yet is older.
    const quiet = {
      ...source.agents[0],
      agent: { ...source.agents[0].agent, agentId: 'quiet', name: 'Quiet' },
      attention: null,
      attentionCount: 0,
      hasUnread: false,
      unreadCount: 0,
      lastActivityAt: 200,
    };
    const rows = buildRosterRows([{
      ...source,
      agents: [quiet, source.agents[0], builder],
    }], {
      agentPreferences: {
        'one:builder': { agentPinned: true },
      },
    });

    expect(rows.filter((row) => row.kind === 'agent').map((row) => row.agentId)).toEqual([
      'builder',
      'quiet',
      'main',
    ]);
    expect(rows[0]).toMatchObject({ agentPinned: true });
    expect(rows.find((row) => row.agentId === 'main')).toMatchObject({
      unreadCount: 2,
      attention: 'approval',
      lastActivityAt: 100,
    });
  });

  it('keeps the same order for a cached snapshot and a live one', () => {
    const live = group('one');
    const cached = group('one', 'cache');
    const order = (rows: ReturnType<typeof buildRosterRows>) => rows.map((row) => row.key);

    expect(order(buildRosterRows([cached]))).toEqual(order(buildRosterRows([live])));
  });

  it('labels pinned session rows with their own human activity time', () => {
    const source = group('one');
    const channel = source.agents[0].sessions[1];
    const rows = buildRosterRows([{
      ...source,
      agents: [{
        ...source.agents[0],
        sessions: [
          source.agents[0].sessions[0],
          { ...channel, updatedAt: 900, lastActivityAt: 300 },
        ],
      }, source.agents[1]],
    }], { pinnedSessionKeys: { 'one:main': [channel.key] } });

    expect(rows[1]).toMatchObject({ kind: 'pinned_session', lastActivityAt: 300 });
  });

  it.each([
    [{ initialized: false, connectionCount: 0, rowCount: 0, activeState: 'idle', hasError: false }, 'loading'],
    [{ initialized: true, connectionCount: 0, rowCount: 0, activeState: 'idle', hasError: false }, 'empty'],
    [{ initialized: true, connectionCount: 1, rowCount: 1, activeState: 'ready', hasError: false, allRowsLocked: true }, 'permission'],
    [{ initialized: true, connectionCount: 1, rowCount: 1, activeState: 'offline', hasError: true }, 'offline'],
    [{ initialized: true, connectionCount: 1, rowCount: 1, activeState: 'ready', hasError: true }, 'error'],
    [{ initialized: true, connectionCount: 1, rowCount: 1, activeState: 'ready', hasError: false }, 'ready'],
    [{ initialized: true, connectionCount: 1, rowCount: 0, activeState: 'handshaking', hasError: false, awaitingRoster: true }, 'loading'],
    [{ initialized: true, connectionCount: 1, rowCount: 0, activeState: 'ready', hasError: false, awaitingRoster: true }, 'loading'],
    [{ initialized: true, connectionCount: 1, rowCount: 0, activeState: 'ready', hasError: true, awaitingRoster: true }, 'empty'],
    [{ initialized: true, connectionCount: 1, rowCount: 0, activeState: 'offline', hasError: false, awaitingRoster: true }, 'empty'],
    [{ initialized: true, connectionCount: 1, rowCount: 0, activeState: 'ready', hasError: false, awaitingRoster: false }, 'empty'],
  ] as const)('resolves the page state deterministically', (input, expected) => {
    expect(resolveRosterPageState(input)).toBe(expected);
  });
});

describe('resolveRosterLiveConnectionIds', () => {
  const mixed = [{ connectionId: 'one' }, { connectionId: 'two' }, { connectionId: 'one' }];
  const live = (patch: Partial<Parameters<typeof resolveRosterLiveConnectionIds>[0]> = {}) => (
    [...resolveRosterLiveConnectionIds({
      rows: mixed,
      activeConnectionId: 'one',
      activeState: 'ready',
      recovering: false,
      offline: false,
      ...patch,
    })]
  );

  it('marks the ready active connection only when the roster mixes connections', () => {
    expect(live()).toEqual(['one']);
    expect(live({ rows: [{ connectionId: 'one' }, { connectionId: 'one' }] })).toEqual([]);
    // Rows of another connection alone never borrow the dot.
    expect(live({ rows: [{ connectionId: 'two' }, { connectionId: 'three' }] })).toEqual([]);
    expect(live({ rows: [] })).toEqual([]);
    expect(live({ activeConnectionId: null })).toEqual([]);
  });

  it('holds the dot through the recovery window and drops it offline, paused or connecting', () => {
    expect(live({ activeState: 'reconnecting', recovering: true })).toEqual(['one']);
    expect(live({ activeState: 'reconnecting' })).toEqual([]);
    expect(live({ activeState: 'connecting' })).toEqual([]);
    expect(live({ activeState: 'idle' })).toEqual([]);
    expect(live({ activeState: 'ready', offline: true })).toEqual([]);
  });

  it('marks every connection kept live beside the active one', () => {
    expect(live({ watchedConnectionIds: ['two'] })).toEqual(['one', 'two']);
    // A watched computer stays marked while the active one is offline.
    expect(live({ offline: true, watchedConnectionIds: ['two'] })).toEqual(['two']);
    // A watched connection without rows, or a roster of one connection, shows none.
    expect(live({ watchedConnectionIds: ['three'] })).toEqual(['one']);
    expect(live({ rows: [{ connectionId: 'two' }], watchedConnectionIds: ['two'] })).toEqual([]);
  });
});

describe('backend marks', () => {
  it('carries each connection\'s backend on its Agent and conversation rows', () => {
    const codex = group('two');
    const rows = buildRosterRows([
      group('one'),
      { ...codex, connection: { ...codex.connection, backendKind: 'codex' } },
    ], { pinnedSessionKeys: { 'one:main': ['agent:main:channel:general'] } });
    expect(rows.filter((row) => row.connectionId === 'one').map((row) => row.backendKind))
      .toEqual(['openclaw', 'openclaw', 'openclaw']);
    expect(rows.filter((row) => row.kind === 'pinned_session').map((row) => row.backendKind)).toEqual(['openclaw']);
    expect(rows.filter((row) => row.connectionId === 'two').every((row) => row.backendKind === 'codex')).toBe(true);
  });

  it('marks Agents only when the roster mixes backends, not merely connections', () => {
    expect(resolveRosterBackendMarks([{ backendKind: 'openclaw' }, { backendKind: 'claude-code' }])).toBe(true);
    // Two OpenClaw Gateways would wear the same crab on every row.
    expect(resolveRosterBackendMarks(buildRosterRows([group('one'), group('two')]))).toBe(false);
    expect(resolveRosterBackendMarks([{ backendKind: 'hermes' }])).toBe(false);
    expect(resolveRosterBackendMarks([])).toBe(false);
  });

  it('names the backend for screen readers unless the Agent name already says it', () => {
    expect(rosterBackendAccessibilityName({ backendKind: 'openclaw', name: 'Lucy' })).toBe('OpenClaw');
    expect(rosterBackendAccessibilityName({ backendKind: 'hermes', name: 'Studio Mac' })).toBe('Hermes');
    expect(rosterBackendAccessibilityName({ backendKind: 'claude-code', name: 'Claude Code' })).toBeNull();
    expect(rosterBackendAccessibilityName({ backendKind: 'pi', name: 'Pi · project' })).toBeNull();
    expect(rosterBackendAccessibilityName({ backendKind: 'deepseek-harness', name: 'DeepSeek Harness · Mac' })).toBeNull();
    expect(rosterBackendAccessibilityName({ backendKind: 'deepseek-harness', name: 'Work laptop' })).toBe('DeepSeek Harness');
    expect(rosterBackendAccessibilityName({ backendKind: 'local-model', name: 'Qwen' })).toBeNull();
  });
});

describe('Chats across computers', () => {
  const options = { readyConnectionId: 'one', approvals: true, questions: true, nativeBranch: true, fullHistory: true };
  const source = (id: string, sessions: SessionDescriptor[], cached = false): RosterConnectionGroup => {
    const base = group(id, cached ? 'cache' : 'live');
    return { ...base, agents: [{ ...base.agents[0], sessions, unreadSessionKeys: sessions.map(item => item.key) }] };
  };
  const task = (key: string, patch: Partial<SessionDescriptor> = {}) => session('one', 'main', key, {
    kind: 'direct', channel: undefined, title: 'Export report', ...patch,
  });

  it('requires explicit live access to compose while keeping unread, working, requests and sorting separate', () => {
    const input = [source('one', [
      task('work', { hasActiveRun: true, lastActivityAt: 5 }),
      task('reply', { lastActivityAt: 4, attention: 'approval' }),
      task('view', { canContinue: false, lastActivityAt: 3 }),
      task('read-only', { source: 'native', lastActivityAt: 2 }),
      task('allowed', { source: 'native', canContinue: true, lastActivityAt: 1 }),
      task('archived', { archived: true }),
    ])];
    const writable = { ...options, chat: true, canAccessAgent: () => true };
    const result = buildInbox(input, writable);
    expect(result.chats.map(row => [row.sessionKey, row.canCompose])).toEqual([
      ['work', true], ['reply', true], ['view', false], ['read-only', false], ['allowed', true],
    ]);
    expect(result.needs.map(row => row.sessionKey)).toEqual(['reply']);
    expect(result.working.map(row => row.sessionKey)).toEqual(['work']);
    expect(result.updates).toHaveLength(5);
    for (const patch of [{ canAccessAgent: undefined }, { canAccessAgent: () => false }, { chat: false },
      { readyConnectionId: null }, { readyConnectionId: 'two' }, { fullHistory: false }]) {
      expect(buildInbox(input, { ...writable, ...patch }).chats.some(row => row.canCompose)).toBe(false);
    }
  });

  it('keeps watch, cache and free/manual access scoped to the exact conversation', () => {
    const live = source('one', [task('shared'), task('free', { kind: 'main' })]);
    const peer = { ...source('two', [task('shared', { connectionId: 'two' })]), source: 'watch' as const };
    const current = { ...options, fullHistory: false, chat: true, canAccessAgent: () => true,
      manualSessions: [{ connectionId: 'two', agentId: 'main', key: 'shared' }] };
    const watch = { connectionId: 'two', nativeBranch: false, questions: true, approvals: true };
    const eligible = (input: RosterConnectionGroup[], chat?: boolean) => buildInbox(input, {
      ...current, watched: [{ ...watch, chat }],
    }).chats.filter(row => row.canCompose).map(row => [row.connectionId, row.sessionKey]);
    expect(eligible([live, peer], true)).toEqual(expect.arrayContaining([['one', 'free'], ['two', 'shared']]));
    expect(eligible([live, peer], true)).toHaveLength(2);
    expect(eligible([live, peer])).toEqual([['one', 'free']]);
    expect(eligible([live, peer], false)).toEqual([['one', 'free']]);
    expect(eligible([{ ...peer, source: 'cache' }], true)).toEqual([]);
    expect(eligible([{ ...live, agents: live.agents.map(row => ({
      ...row, agent: { ...row.agent, entryMode: 'sessions' },
    })) }])).toHaveLength(2);
  });

  it('orders by human activity across hosts while preserving duplicate project names and exact targets', () => {
    const project = { id: 'p', name: 'Project A', available: true, path: '/private/home/docs' };
    const first = task('shared', { project, updatedAt: 999, lastActivityAt: 1 });
    const other = { ...first, connectionId: 'two', lastActivityAt: 2, attention: 'approval' as const, hasActiveRun: true };
    const inbox = buildInbox([
      source('one', [first, first, task('cron', { kind: 'cron' }), task('child', { kind: 'subagent' }),
        task('gone', { archived: true }), other, task('foreign', { agentId: 'other' })]),
      source('two', [other], true),
    ], options);
    expect(inbox.chats.map(item => [item.sourceNames, item.connectionId, item.sessionKey])).toEqual([
      [['Project A', 'two'], 'two', 'shared'], [['Project A', 'one'], 'one', 'shared'],
    ]);
    expect(inbox.chats[0]).toMatchObject({ cached: true, attention: null, working: false, unreadCount: 0 });
    expect(inbox.updates.map(item => item.connectionId)).toEqual(['one']);
    expect(JSON.stringify(inbox)).not.toContain(project.path);
  });

  it('treats a connection kept live beside the active one as current, by its own backend', () => {
    const waiting = { ...task('ask', { attention: 'input', lastActivityAt: 30 }), connectionId: 'two' };
    const running = { ...task('run', { hasActiveRun: true, lastActivityAt: 20 }), connectionId: 'two' };
    const watching = (sessions: SessionDescriptor[]): RosterConnectionGroup => ({ ...source('two', sessions), source: 'watch' });
    const input = [source('one', [task('idle')]), watching([waiting, running])];
    const watched = [{ connectionId: 'two', questions: true, approvals: false, nativeBranch: false }];

    const inbox = buildInbox(input, { ...options, questions: false, watched,
      runActivities: [{ connectionId: 'two', sessionKey: 'run', runId: 'r', phase: 'tool' }] });

    expect(inbox.needs.map(item => [item.connectionId, item.sessionKey])).toEqual([['two', 'ask']]);
    expect(inbox.working.map(item => [item.connectionId, item.sessionKey, item.activity])).toEqual([['two', 'run', 'tool']]);
    expect(inbox.chats.filter(item => item.connectionId === 'two').every(item => !item.cached && item.unreadCount === 1)).toBe(true);
    // The watched backend decides what it can ask for, not the active one.
    expect(buildInbox(input, { ...options, watched: [{ ...watched[0]!, questions: false }] }).needs).toEqual([]);
    // Without the runtime naming it as watched, the group stays a saved copy.
    expect(buildInbox(input, options).chats.filter(item => item.connectionId === 'two').every(item => item.cached)).toBe(true);
    // An activity of the same session key on another connection never leaks across.
    expect(buildInbox(input, { ...options, watched,
      runActivities: [{ connectionId: 'one', sessionKey: 'run', runId: 'r', phase: 'tool' }] })
      .working.map(item => item.activity)).toEqual([undefined]);
  });

  it('surfaces only actionable requests and puts them first among unread chats', () => {
    const sessions = [
      task('question', { attention: 'input', lastActivityAt: 16, hasActiveRun: true }),
      task('approval', { attention: 'approval', lastActivityAt: 18 }),
      task('running', { hasActiveRun: true, lastActivityAt: 22 }), task('tool', { lastActivityAt: 24 }),
      task('blocked', { attention: 'approval', source: 'native' }),
      task('error', { attention: 'error' }),
    ];
    const input = [source('one', sessions)];
    const result = buildInbox(input, { ...options,
      runActivities: [{ connectionId: 'one', sessionKey: 'tool', runId: 'run', phase: 'tool' }],
    });
    expect(result.needs.map(item => item.sessionKey)).toEqual(['approval', 'question']);
    expect(result.working.map(item => item.sessionKey)).toEqual(['tool', 'running']);
    expect(result.updates.slice(0, 2)).toEqual(result.needs);
    for (const patch of [{ readyConnectionId: null }, { canAccessAgent: () => false }]) {
      expect(buildInbox(input, { ...options, ...patch })).toMatchObject({ needs: [], working: [], updates: [] });
    }
    expect(buildInbox(input, { ...options, approvals: false, questions: false }).needs).toEqual([]);
    expect(buildInbox(input, { ...options, fullHistory: false }).needs).toEqual([]);
    expect(buildInbox(input, { ...options, fullHistory: false,
      manualSessions: [{ connectionId: 'one', agentId: 'main', key: 'approval' }],
    }).needs.map(item => item.sessionKey)).toEqual(['approval']);
  });

  it.each(['openclaw', 'hermes', 'codex', 'claude-code', 'deepseek-harness', 'pi', 'local-model'] as const)(
    'keeps %s session identities and ignores inactive live flags', backendKind => {
      const input = source('one', [task('s', { hasActiveRun: true, attention: 'input' })]);
      const inbox = buildInbox([{ ...input, connection: { ...input.connection, backendKind } }],
        { ...options, readyConnectionId: 'two' });
      expect(inbox.chats).toMatchObject([{ backendKind, connectionId: 'one', sessionKey: 's', cached: true }]);
      expect(inbox).toMatchObject({ needs: [], updates: [], working: [] });
    });
});
