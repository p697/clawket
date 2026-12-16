import { resolveCapabilities } from '@clawket/agent-protocol';
import type {
  AgentDescriptor,
  ConnectionDescriptor,
  SessionDescriptor,
} from '@clawket/agent-protocol';
import type { RosterConnectionGroup } from '../../connection';
import type {
  CachedMessage,
  CachedSessionMeta,
} from '../../services/chat-cache';
import type { FavoritedMessage } from '../../services/message-favorites';
import {
  addRecentSearch,
  buildSearchModel,
  normalizeRecentSearches,
  resolveSearchPageState,
  searchSessionId,
  shouldShowSearchFilters,
  splitHighlightSegments,
} from './model';

const actions = { rename: true, reset: true, delete: true, pin: true };

function connection(
  id: string,
  backendKind: ConnectionDescriptor['backendKind'] = 'openclaw',
): ConnectionDescriptor {
  return {
    id,
    backendKind,
    transportKind: ({ openclaw: 'relay', hermes: 'relay', 'local-model': 'relay', pi: 'relay', codex: 'relay', 'claude-code': 'relay', 'deepseek-harness': 'relay' } as const)[backendKind],
    label: id === 'home' ? 'Home server' : 'Travel server',
    createdAt: 1,
    isFreeSlot: true,
  };
}

function agent(connectionId: string, name = 'Launch Agent'): AgentDescriptor {
  return {
    connectionId,
    agentId: 'main',
    name,
    emoji: 'L',
    isMain: true,
    mainSessionKey: 'agent:main:main',
  };
}

function session(
  connectionId: string,
  key: string,
  title: string,
  updatedAt: number,
): SessionDescriptor {
  return {
    connectionId,
    agentId: 'main',
    key,
    kind: key.endsWith(':main') ? 'main' : 'channel',
    title,
    updatedAt,
    preview: 'Launch notes',
    hasActiveRun: false,
    attention: null,
    allowedActions: actions,
  };
}

function rosterGroup(
  descriptor: ConnectionDescriptor,
  source: 'live' | 'cache',
  sessions: ReadonlyArray<SessionDescriptor>,
): RosterConnectionGroup {
  const descriptorAgent = agent(descriptor.id);
  return {
    connection: descriptor,
    source,
    syncedAt: 100,
    agents: [{
      agent: descriptorAgent,
      sessions,
      preview: 'Launch preview',
      lastActivityAt: sessions[0]?.updatedAt ?? null,
      unreadCount: 0,
      hasUnread: false,
      attentionCount: 0,
      attention: null,
    }],
    unreadCount: 0,
    attentionCount: 0,
    lastActivityAt: sessions[0]?.updatedAt ?? null,
  };
}

function cachedMeta(
  connectionId: string,
  key: string,
  updatedAt: number,
): CachedSessionMeta {
  return {
    storageKey: `storage:${connectionId}:${key}`,
    gatewayConfigId: connectionId,
    agentId: 'main',
    agentName: 'Launch Agent',
    sessionKey: key,
    sessionLabel: key.includes('cached') ? 'Cached launch' : 'Launch room',
    messageCount: 1,
    lastMessageMs: updatedAt,
    lastMessagePreview: 'Launch cached preview',
    updatedAt,
  };
}

function cachedMessage(id: string, text: string, timestampMs: number): CachedMessage {
  return { id, role: 'assistant', text, timestampMs };
}

function favorite(connectionId: string): FavoritedMessage {
  return {
    favoriteKey: `favorite:${connectionId}`,
    favoritedAt: 250,
    gatewayConfigId: connectionId,
    agentId: 'main',
    agentName: 'Launch Agent',
    sessionKey: 'agent:main:main',
    sessionLabel: 'Launch room',
    messageId: 'favorite-message',
    role: 'assistant',
    text: 'Favorite launch answer',
    timestampMs: 250,
  };
}

function buildInput() {
  const home = connection('home');
  const travel = connection('travel', 'hermes');
  const homeMain = session('home', 'agent:main:main', 'Launch room', 300);
  const travelMain = session('travel', 'main', 'Launch travel', 200);
  const travelCache = cachedMeta('travel', 'cached:launch', 400);
  return {
    query: 'launch',
    connections: [home, travel],
    roster: [
      rosterGroup(home, 'live', [homeMain]),
      rosterGroup(travel, 'cache', [travelMain]),
    ],
    cachedSessions: [cachedMeta('home', homeMain.key, 350), travelCache],
    messageMatches: [{
      meta: cachedMeta('home', homeMain.key, 350),
      matches: [cachedMessage('message', 'A local launch message', 500)],
    }],
    favorites: [favorite('home')],
    capabilitiesByConnection: {
      home: resolveCapabilities('openclaw'),
      travel: resolveCapabilities('hermes'),
    },
    isPro: true,
  } as const;
}

describe('global Search model', () => {
  it('shows why two weekend markets match, keeping the original Agent number and draft separate', () => {
    const input = buildInput();
    const key = 'market';
    const roster = input.connections.map((host, index) => rosterGroup(host, 'live', [{
      ...session(host.id, key, '周末市集', 100 - index),
      preview: index ? '周日有 **8** 个摊位确认。' : '周六的 14 个摊位已到齐。',
    }]));
    const rows = buildSearchModel({ ...input, roster, query: '摊位',
      drafts: { ids: new Set([searchSessionId('travel', 'main', key)]), label: '草稿', filter: 'Drafts' },
    }).sections.flatMap(s => s.results);
    expect(rows).toMatchObject([
      { agentNumber: 1, connectionId: 'home', match: { before: '周六的 14 个', hit: '摊位', after: '已到齐。' } },
      { agentNumber: 2, connectionId: 'travel', subtitle: '草稿 · Travel server', draft: true,
        match: { before: '周日有 8 个', hit: '摊位', after: '确认。' } },
    ]);
  });

  it('shows only the permitted preview, scoped to the exact live or cached chat', () => {
    const input = buildInput();
    const key = 'market';
    const entry = { ...session('home', key, 'Weekend', 100), preview: 'Three tents' };
    const cache = { ...cachedMeta('home', key, 200), lastMessagePreview: 'Two tents' };
    const group = (row: typeof entry) => rosterGroup(input.connections[0], 'live', [row]);
    const scoped = { ...input, query: 'tents', roster: [group(entry)], cachedSessions: [cache] };
    const manualSessions = [{ connectionId: 'home', agentId: 'main', key }];
    const rows = (patch: Partial<Parameters<typeof buildSearchModel>[0]>) =>
      buildSearchModel({ ...scoped, ...patch }).sections.flatMap(s => s.results);
    expect(rows({})).toMatchObject([{ source: 'live', match: { before: 'Three ' } }]);
    expect(rows({ roster: [] })).toMatchObject([{ source: 'cache', match: { before: 'Two ' } }]);
    expect(rows({ roster: [group({ ...entry, preview: 'Cleared' })] })).toEqual([]);
    expect(rows({ roster: [group({ ...entry, agentId: 'other' })], cachedSessions: [] })).toEqual([]);
    expect(rows({ isPro: false })).toEqual([]);
    expect(rows({ isPro: false, manualSessions })).toMatchObject([{ match: { hit: 'tents' } }]);
    expect(rows({ isPro: false, manualSessions: [{ ...manualSessions[0], agentId: 'other' }] })).toEqual([]);
    expect(rows({ resolveThreadLockedReason: () => 'agents' })).toEqual([]);
    expect(rows({ canOpenThread: () => false, roster: [] })).toEqual([]);
    expect(rows({ capabilitiesByConnection: { home: resolveCapabilities('openclaw', { history: false }) } })).toEqual([]);
  });

  it('keeps a merged main shortcut compact and the preview-only match on that exact conversation', () => {
    const input = buildInput();
    const entry = { ...session('home', 'agent:main:main', 'Launch Agent', 100), preview: 'Launch Agent has tickets.' };
    const roster = [rosterGroup(input.connections[0], 'live', [entry])];
    const results = (query: string) => buildSearchModel({
      ...input, roster, query, isPro: false, cachedSessions: [], messageMatches: [], favorites: [],
    }).sections.flatMap(s => s.results);
    expect(results('Launch Agent')).toMatchObject([{ kind: 'agent', mainSession: true }]);
    expect(results('Launch Agent')[0].match).toBeUndefined();
    expect(results('tickets')).toMatchObject([{ kind: 'session', sessionKey: entry.key, match: { hit: 'tickets' } }]);
  });

  it('explains long message, saved and tool hits without indexing hidden control fragments', () => {
    const input = buildInput();
    const text = '<think>hidden</think><final>' + 'Evening '.repeat(20) + '**MARKET** opens.</final>';
    const matches = [
      cachedMessage('one', text, 300), { ...cachedMessage('two', 'Done', 200), toolSummary: 'Market report' },
      cachedMessage('three', 'hidden market</think>other', 100),
    ];
    const results = (query: string) => buildSearchModel({
      ...input, query, messageMatches: [{ meta: cachedMeta('home', 'main', 100), matches }],
      favorites: [{ ...favorite('home'), text }],
    }).sections.flatMap(s => s.results);
    const rows = results('market');
    expect(rows).toMatchObject([
      { kind: 'message', messageId: 'one', match: { hit: 'MARKET' } },
      { kind: 'message', messageId: 'two', text: 'Market report', match: { hit: 'Market' } },
      { kind: 'favorite', match: { hit: 'MARKET' } },
    ]);
    expect(JSON.stringify(rows)).not.toContain('hidden');
    expect(results('hidden')).toEqual([]);
  });

  it('offers one shortcut per exact main chat while keeping other same-named destinations', () => {
    const base = buildInput();
    const key = 'agent:main:main';
    const home = session('home', key, 'Launch Agent', 100);
    const peer = session('travel', key, 'Launch Agent', 200);
    const side = session('home', 'agent:main:direct:trip', 'Launch Agent', 300);
    const input = { ...base, query: 'Launch Agent', roster: [
      rosterGroup(base.connections[0]!, 'live', [side, home]),
      rosterGroup(base.connections[1]!, 'cache', [peer]),
    ], cachedSessions: [cachedMeta('home', key, 400)], messageMatches: [], favorites: [] };
    const model = buildSearchModel(input);
    expect(model.sections.map(s => [s.kind, s.results.length])).toEqual([['agents', 2], ['sessions', 1]]);
    expect(model.sections[0]?.results.find(row => row.connectionId === 'home'))
      .toMatchObject({ mainSession: true, updatedAt: 100 });
    expect(model.sections[1]?.results[0]).toMatchObject({ sessionKey: side.key });
    expect(model.availableResultCount).toBe(3);
    expect(model.visibleResultCount).toBe(3);
    const second = buildSearchModel({ ...input, query: 'Launch Agent #2' });
    expect(second.sections).toHaveLength(1);
    expect(second.sections[0]?.results).toMatchObject([{ kind: 'agent', connectionId: 'travel', agentNumber: 2, mainSession: true }]);
    expect(buildSearchModel({ ...input, query: 'Launch notes' }).sections[0]?.results).toHaveLength(3);
  });

  it('keeps a different title, a project or a draft that gives the main session its own meaning', () => {
    const input = buildInput();
    const key = 'agent:main:main';
    const search = (row: SessionDescriptor, draft = false) => buildSearchModel({
      ...input, query: 'Launch Agent', roster: [rosterGroup(input.connections[0]!, 'live', [row])],
      cachedSessions: [], messageMatches: [], favorites: [],
      drafts: { label: 'Draft', filter: 'Drafts', ids: new Set(draft ? [searchSessionId('home', 'main', key)] : []) },
    }).sections.flatMap(s => s.results);
    const main = session('home', key, 'Launch Agent', 100);
    expect(search(main)).toMatchObject([{ kind: 'agent' }]);
    expect(search({ ...main, title: 'Trip' })).toHaveLength(2);
    expect(search({ ...main, project: { name: 'Trip', id: 'trip', path: '/trip', available: true } })).toHaveLength(2);
    expect(search(main, true)).toMatchObject([{ kind: 'agent' }, { kind: 'session', draft: true }]);
  });

  it('shows the matching connection on a separate chat, including saved rows without an agent number', () => {
    const input = buildInput();
    const home = input.connections[0];
    const seaside = session('home', 'agent:main:direct:seaside', 'Seaside walk', 300);
    const roster = [rosterGroup(home, 'live', [seaside])];
    const cachedSessions = [cachedMeta('home', 'cached:launch', 200)];
    const search = (query: string, connections: readonly ConnectionDescriptor[] = [home]) => buildSearchModel({
      ...input, query, connections, roster, cachedSessions,
    }).sections.flatMap(section => section.results).filter(row => row.kind === 'session');
    expect(search('HOME SERVER').map(row => row.subtitle)).toEqual([
      'Launch Agent · Home server', 'Launch Agent · Home server',
    ]);
    expect(search('walk')).toMatchObject([{ subtitle: 'Launch Agent' }]);
    expect(search('walk', input.connections)).toMatchObject([{ subtitle: 'Launch Agent · Home server' }]);
    expect(search('Travel server')).toEqual([]);
  });

  it('leaves a cache-only internal agent ID out of a matching connection subtitle', () => {
    const input = buildInput();
    const model = buildSearchModel({
      ...input, query: 'Home server', roster: [],
      cachedSessions: [{ ...cachedMeta('home', 'cached:launch', 200), agentName: '', agentId: 'private-agent-id' }],
    });
    const sessions = model.sections.flatMap(section => section.results).filter(row => row.kind === 'session');
    expect(sessions).toMatchObject([{ subtitle: 'Home server' }]);
  });

  it('keeps the same Agent number when the search narrows to one connection', () => {
    const input = buildInput();
    const query = 'launch agent #2';
    const rows = buildSearchModel({ ...input, query, roster: [...input.roster].reverse() })
      .sections.flatMap(section => section.results);
    expect(rows.length).toBeGreaterThan(1);
    expect(rows.some(row => row.kind === 'agent')).toBe(true);
    expect(rows.some(row => row.kind === 'session')).toBe(true);
    for (const row of rows) {
      expect(row).toMatchObject({ connectionId: 'travel', agentId: 'main', agentNumber: 2, agentName: 'Launch Agent' });
      if (row.kind === 'session') expect(row.subtitle).toBe('Travel server');
    }
    expect(buildSearchModel({ ...input, query, roster: [input.roster[1]] }).availableResultCount).toBe(0);
  });

  it.each(['openclaw', 'hermes', 'codex', 'claude-code', 'pi', 'deepseek-harness', 'local-model'] as const)(
    'returns one matching draft in the supported %s search section',
    backend => {
      const host = connection('home', backend);
      const key = 'agent:main:main';
      const ids = new Set([searchSessionId(host.id, 'main', key)]);
      const rows = buildSearchModel({
        ...buildInput(), query: 'drafts', connections: [host], drafts: { ids, label: 'Draft', filter: 'Drafts' },
        roster: [rosterGroup(host, 'live', [session(host.id, key, 'Launch room', 300)])],
        capabilitiesByConnection: { home: resolveCapabilities(backend) },
      }).sections.flatMap(section => section.results);
      expect(rows).toMatchObject([{ kind: backend === 'local-model' ? 'agent' : 'session',
        connectionId: host.id, agentId: 'main', sessionKey: key, draft: true }]);
    },
  );

  it('matches localized draft labels only in their exact live connection, Agent and session', () => {
    const input = buildInput();
    const [home, travel] = input.roster;
    const main = home.agents[0]!;
    const item = main.sessions[0]!;
    const sibling = { ...main, agent: { ...main.agent, agentId: 'peer' },
      sessions: [{ ...item, agentId: 'peer' }] };
    const roster = [{ ...home, agents: [main, sibling] }, travel];
    const ids = new Set([searchSessionId('home', 'peer', item.key), searchSessionId('travel', 'main', 'main')]);
    const drafts = { ids, label: '草稿', filter: 'Drafts' };
    const search = (query: string, allowed = true) => buildSearchModel({
      ...input, query, drafts, roster, canOpenThread: () => allowed,
    }).sections.flatMap(section => section.results).filter(row => row.kind === 'session');
    for (const query of ['草稿', 'drafts', 'Draft']) {
      expect(search(query)).toMatchObject([{ connectionId: 'home', agentId: 'peer', sessionKey: item.key,
        source: 'live', draft: true, agentName: 'Launch Agent', agentNumber: 2, subtitle: '草稿 · Home server' }]);
    }
    expect(search('草稿', false)).toHaveLength(0);
    expect(search('Launch').filter(row => row.connectionId === 'home')).toHaveLength(2);
    expect(search('Launch').filter(row => row.draft).map(row => row.agentId)).toEqual(['peer']);
    expect(search('Launch', false).some(row => row.draft)).toBe(false);
  });

  it('searches the project number users see without using the folder path or a different connection', () => {
    const input = buildInput();
    const chats = ['west', 'east'].map((id, i) => ({
      ...session('home', id, 'Checklist', 300 + i),
      project: { id, name: 'Opening', path: '/private/' + id, available: true },
    }));
    const roster = [rosterGroup(input.connections[0], 'live', chats)];
    const results = (query: string, allowed = true) => buildSearchModel({
      ...input, roster, query, canOpenThread: () => allowed,
    }).sections.flatMap(section => section.results).filter(row => row.kind === 'session');
    expect(results('opening #2')).toMatchObject([{ sessionKey: 'west', subtitle: expect.stringContaining('Opening #2') }]);
    expect(results('Home server').find(row => row.kind === 'session' && row.sessionKey === 'west'))
      .toMatchObject({ subtitle: 'Opening #2 · Home server' });
    expect(results('/private/')).toHaveLength(0);
    expect(results('opening #2', false)).toHaveLength(0);
  });

  it('distinguishes matching names by the same visible context as the inbox', () => {
    const input = buildInput();
    const key = 'agent:main:main';
    const hosts = input.connections;
    const ids = new Set(hosts.map(host => searchSessionId(host.id, 'main', key)));
    const rows = buildSearchModel({
      ...input, query: 'draft', drafts: { ids, label: 'Draft', filter: 'Drafts' },
      roster: hosts.map(host => rosterGroup(host, 'live', [session(host.id, key, 'Launch Agent', 300)])),
    }).sections.flatMap(section => section.results);
    expect(rows.map(row => row.subtitle).sort()).toEqual(['Draft · Home server', 'Draft · Travel server']);
  });

  it('finds a chat-only Agent through its existing result without unlocking session lists or duplicate rows', () => {
    const input = buildInput();
    const ids = new Set([searchSessionId('home', 'main', 'agent:main:main')]);
    const results = (chat: boolean, sessions: boolean) => buildSearchModel({
      ...input, query: 'draft', drafts: { ids, label: 'Draft', filter: 'Drafts' },
      capabilitiesByConnection: { home: resolveCapabilities('openclaw', { chat, sessions }) },
    }).sections.flatMap(section => section.results);
    expect(results(true, false)).toMatchObject([{ kind: 'agent', sessionKey: 'agent:main:main',
      draft: true, subtitle: 'Draft · Home server' }]);
    expect(results(true, true)).toMatchObject([{ kind: 'session', draft: true }]);
    expect(results(false, true)).toHaveLength(0);
  });

  it('finds sessions by project name without indexing private directories', () => {
    const input = buildInput();
    const remote = { ...session('travel', 'remote', 'Fix export', 90),
      project: { name: 'Fieldnotes', path: '/private-folder/docs', id: 'project', available: true } };
    const search = (query: string) => buildSearchModel({ ...input, query,
      roster: [rosterGroup(connection('travel', 'codex'), 'cache', [remote])],
    }).sections.flatMap(section => section.results).filter(result => result.kind === 'session');
    expect(search('Fieldnotes')).toMatchObject([{ connectionId: 'travel', sessionKey: 'remote',
      subtitle: 'Fieldnotes · Travel server' }]);
    expect(search('private-folder')).toHaveLength(0);
  });

  it('opens an explicitly created session for free only in its exact connection and Agent scope', () => {
    const input = buildInput();
    const key = 'manual-topic';
    const scoped = { ...input, isPro: false,
      messageMatches: [{ meta: cachedMeta('home', key, 350), matches: [cachedMessage('own', 'launch notes', 500)] }],
      manualSessions: [{ connectionId: 'home', agentId: 'main', key }],
    };
    const result = (value: typeof scoped) => buildSearchModel(value).sections.flatMap((section) => section.results).find((row) => row.kind === 'message');
    expect(result(scoped)).toMatchObject({ text: 'launch notes' });
    expect(result(scoped)?.lockedReason).toBeUndefined();
    expect(result({ ...scoped, manualSessions: [{ connectionId: 'travel', agentId: 'main', key }] })).toMatchObject({ text: '', lockedReason: 'messageHistory' });
    expect(result({ ...scoped, manualSessions: [{ connectionId: 'home', agentId: 'other', key }] })).toMatchObject({ text: '', lockedReason: 'messageHistory' });
  });
  it('opens every conversation of a sessions-first Agent for free', () => {
    const input = buildInput();
    const key = 'codex:native:thread-1';
    const codexRoster = input.roster.map((group) => group.connection.id !== 'home' ? group : {
      ...group,
      agents: group.agents.map((row) => ({ ...row, agent: { ...row.agent, entryMode: 'sessions' as const, mainSessionKey: '' } })),
    });
    const scoped = { ...input, isPro: false, roster: codexRoster,
      messageMatches: [{ meta: cachedMeta('home', key, 350), matches: [cachedMessage('desktop', 'launch plan from the desktop', 500)] }],
    };
    const message = buildSearchModel(scoped).sections.flatMap((section) => section.results).find((row) => row.kind === 'message');
    expect(message).toMatchObject({ text: 'launch plan from the desktop' });
    expect(message?.lockedReason).toBeUndefined();
    // The same conversation under an Agent with a main conversation stays Pro.
    const other = buildSearchModel({ ...scoped, roster: input.roster }).sections.flatMap((section) => section.results).find((row) => row.kind === 'message');
    expect(other).toMatchObject({ text: '', lockedReason: 'messageHistory' });
  });
  it('keeps non-main search results discoverable without exposing locked excerpts', () => {
    const input = buildInput();
    const otherSession = 'agent:main:slack:channel:one';
    const restricted = {
      ...input,
      isPro: false,
      messageMatches: [{ meta: cachedMeta('home', otherSession, 350), matches: [cachedMessage('secret', 'launch secret history', 500)] }],
      favorites: [{ ...favorite('home'), sessionKey: otherSession }],
    };
    const results = buildSearchModel(restricted).sections.flatMap((section) => section.results);
    const excerpts = results.filter((result) => result.kind === 'message' || result.kind === 'favorite');
    expect(excerpts).toHaveLength(2);
    expect(excerpts.every((result) => result.text === '' && result.lockedReason)).toBe(true);
    const unlocked = buildSearchModel({ ...restricted, isPro: true }).sections.flatMap((section) => section.results);
    expect(unlocked.find((result) => result.kind === 'message')).toMatchObject({ text: 'launch secret history' });
  });

  it('builds all four result sections across live and cached connections', () => {
    const model = buildSearchModel(buildInput());

    expect(model.sections.map((section) => section.kind)).toEqual([
      'agents',
      'sessions',
      'messages',
      'favorites',
    ]);
    expect(model.sections.find((section) => section.kind === 'agents')?.results).toHaveLength(2);
    // Agent results carry their product so a product Agent shows the same official face as on the roster.
    expect(model.sections.find((section) => section.kind === 'agents')?.results
      .map((result) => [result.connectionId, result.kind === 'agent' ? result.backendKind : null]))
      .toEqual(expect.arrayContaining([['home', 'openclaw'], ['travel', 'hermes']]));
    expect(model.sections.find((section) => section.kind === 'sessions')?.results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ title: 'Cached launch', source: 'cache' }),
        expect.objectContaining({ title: 'Launch room', source: 'live' }),
      ]),
    );
    expect(model.sections.find((section) => section.kind === 'messages')?.results[0]).toMatchObject({
      messageId: 'message',
      text: 'A local launch message',
    });
    expect(model.sections.find((section) => section.kind === 'favorites')?.results[0]).toMatchObject({
      favoriteKey: 'favorite:home',
    });
  });

  it('deduplicates live and chat-cache sessions and sorts every section by recency', () => {
    const model = buildSearchModel(buildInput());
    const sessions = model.sections.find((section) => section.kind === 'sessions')?.results ?? [];

    expect(sessions.map((result) => result.title)).toEqual([
      'Cached launch',
      'Launch room',
      'Launch travel',
    ]);
    expect(sessions.filter((result) => result.sessionKey === 'agent:main:main')).toHaveLength(1);
  });

  it('lists every favorite under an empty query so Search doubles as the favorites browser', () => {
    const input = buildInput();
    const browse = buildSearchModel({
      ...input,
      query: '   ',
      favorites: [
        { ...favorite('home'), favoriteKey: 'favorite:old', messageId: 'old', text: 'Older note', timestampMs: 100 },
        favorite('home'),
        { ...favorite('travel'), text: 'Unrelated travel note' },
      ],
    });

    expect(browse.sections).toEqual([]);
    expect(browse.availableResultCount).toBe(0);
    expect(browse.favorites.map((result) => result.favoriteKey)).toEqual([
      'favorite:home',
      'favorite:travel',
      'favorite:old',
    ]);
    expect(browse.favorites.every((result) => result.kind === 'favorite' && !result.lockedReason)).toBe(true);
    expect(buildSearchModel({ ...input, query: '', isPro: false }).favorites[0]?.lockedReason).toBeUndefined();
    expect(buildSearchModel(input).favorites).toEqual([]);
  });

  it('filters to messages or favorites without changing the all-results count', () => {
    const messages = buildSearchModel({ ...buildInput(), filter: 'messages' });
    const favorites = buildSearchModel({ ...buildInput(), filter: 'favorites' });

    expect(messages.sections.map((section) => section.kind)).toEqual(['messages']);
    expect(favorites.sections.map((section) => section.kind)).toEqual(['favorites']);
    expect(messages.availableResultCount).toBe(favorites.availableResultCount);
    expect(messages.visibleResultCount).toBe(1);
    expect(favorites.visibleResultCount).toBe(1);
  });

  it('uses capabilities to omit unsupported session and history results', () => {
    const input = buildInput();
    const model = buildSearchModel({
      ...input,
      capabilitiesByConnection: {
        ...input.capabilitiesByConnection,
        home: resolveCapabilities('openclaw', { sessions: false, history: false }),
      },
    });

    expect(model.sections.find((section) => section.kind === 'agents')?.results).toEqual(
      expect.arrayContaining([expect.objectContaining({ connectionId: 'home' })]),
    );
    expect(model.sections.find((section) => section.kind === 'messages')).toBeUndefined();
    expect(model.sections.find((section) => section.kind === 'favorites')).toBeUndefined();
    expect(model.sections.find((section) => section.kind === 'sessions')?.results).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ connectionId: 'home' })]),
    );
  });

  it('preserves exact connection and agent quota reasons before history access', () => {
    const model = buildSearchModel({
      ...buildInput(),
      isPro: false,
      resolveThreadLockedReason: (connectionId) => (
        connectionId === 'home' ? 'gatewayConnections' : 'agents'
      ),
    });

    expect(model.sections.flatMap((section) => section.results).filter(
      (result) => result.kind === 'message' || result.kind === 'favorite',
    )).toEqual(expect.arrayContaining([
      expect.objectContaining({ lockedReason: 'gatewayConnections' }),
    ]));
    expect(model.sections.flatMap((section) => section.results).filter(
      (result) => result.kind === 'agent' || result.kind === 'session',
    )).toEqual(expect.arrayContaining([
      expect.objectContaining({ connectionId: 'home', lockedReason: 'gatewayConnections' }),
      expect.objectContaining({ connectionId: 'travel', lockedReason: 'agents' }),
    ]));

    const proModel = buildSearchModel({
      ...buildInput(),
      resolveThreadLockedReason: (connectionId) => (
        connectionId === 'home' ? 'gatewayConnections' : null
      ),
    });
    expect(proModel.sections.flatMap((section) => section.results).filter(
      (result) => result.kind === 'message' || result.kind === 'favorite',
    )).toEqual(expect.arrayContaining([
      expect.objectContaining({ lockedReason: 'gatewayConnections' }),
    ]));
    const locked = proModel.sections.flatMap(section => section.results)
      .filter(row => row.kind === 'message' || row.kind === 'favorite');
    expect(locked).toHaveLength(2);
    expect(locked.every(row => row.text === '' && !row.match)).toBe(true);
    expect(buildSearchModel({ ...buildInput(), query: '', canOpenThread: () => false }).favorites)
      .toMatchObject([{ lockedReason: 'agents', text: '' }]);
  });

  it('keeps the legacy boolean thread-access policy as an agents fallback', () => {
    const model = buildSearchModel({
      ...buildInput(),
      canOpenThread: (_connectionId, agentId) => agentId !== 'main',
    });

    expect(model.sections.flatMap((section) => section.results)).toEqual(expect.arrayContaining([
      expect.objectContaining({ lockedReason: 'agents' }),
    ]));
  });

  it('normalizes recent searches with case-insensitive uniqueness and a bound', () => {
    expect(normalizeRecentSearches([' Launch ', 'launch', '', 'Hermes'], 2)).toEqual([
      'Launch',
      'Hermes',
    ]);
    expect(addRecentSearch(['Hermes', 'Launch'], ' launch ')).toEqual([
      'launch',
      'Hermes',
    ]);
  });

  it('splits every case-insensitive highlight without interpreting regex characters', () => {
    expect(splitHighlightSegments('İ🛒周日周日', '周日')).toEqual([
      { text: 'İ🛒', matched: false }, { text: '周日', matched: true }, { text: '周日', matched: true },
    ]);
    expect(splitHighlightSegments('Launch + launch', 'LAUNCH')).toEqual([
      { text: 'Launch', matched: true },
      { text: ' + ', matched: false },
      { text: 'launch', matched: true },
    ]);
    expect(splitHighlightSegments('a+b', '+')).toEqual([
      { text: 'a', matched: false },
      { text: '+', matched: true },
      { text: 'b', matched: false },
    ]);
  });

  it.each([
    [{ initialized: false, permitted: true, loading: false, offline: false, visibleResultCount: 0, recentSearchCount: 0, favoriteCount: 0, hasQuery: false }, 'loading'],
    [{ initialized: true, permitted: false, loading: false, offline: false, visibleResultCount: 1, recentSearchCount: 0, favoriteCount: 0, hasQuery: true }, 'permission'],
    [{ initialized: true, permitted: true, loading: false, offline: false, errorCode: 'network', visibleResultCount: 1, recentSearchCount: 0, favoriteCount: 0, hasQuery: true }, 'error'],
    [{ initialized: true, permitted: true, loading: false, offline: true, visibleResultCount: 1, recentSearchCount: 0, favoriteCount: 0, hasQuery: true }, 'offline'],
    [{ initialized: true, permitted: true, loading: false, offline: false, visibleResultCount: 0, recentSearchCount: 0, favoriteCount: 0, hasQuery: true }, 'empty'],
    [{ initialized: true, permitted: true, loading: false, offline: false, visibleResultCount: 1, recentSearchCount: 0, favoriteCount: 0, hasQuery: true }, 'ready'],
    [{ initialized: true, permitted: true, loading: false, offline: false, visibleResultCount: 0, recentSearchCount: 0, favoriteCount: 0, hasQuery: false }, 'empty'],
    [{ initialized: true, permitted: true, loading: false, offline: false, visibleResultCount: 0, recentSearchCount: 1, favoriteCount: 0, hasQuery: false }, 'ready'],
    [{ initialized: true, permitted: true, loading: false, offline: false, visibleResultCount: 0, recentSearchCount: 0, favoriteCount: 1, hasQuery: false }, 'ready'],
  ] as const)('resolves all Search page states', (input, expected) => {
    expect(resolveSearchPageState(input)).toBe(expected);
  });

  it('shows the three filters only after results exceed one compact screen', () => {
    expect(shouldShowSearchFilters(6)).toBe(false);
    expect(shouldShowSearchFilters(7)).toBe(true);
  });
});
