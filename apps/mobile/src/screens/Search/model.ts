import { conversationSource, isFreeConversation } from '../../utils/session-preview';
import { formatSearchSnippet } from '../../utils/message-display';
import { numberedAgent, rosterAgentLabels } from '../../chat/rosterLabels';
import { sessionProjectLabels } from '../../chat/projectLabels';
import { literalMatches, type MatchExcerpt } from '../../chat/text-matches';
import {
  sessionActivityAt,
  type AgentDescriptor,
  type BackendKind,
  type Capabilities,
  type ConnectionDescriptor,
} from '@clawket/agent-protocol';
import type { RosterConnectionGroup } from '../../connection';
import type {
  CachedMessage,
  CachedSessionMeta,
} from '../../services/chat-cache';
import type { FavoritedMessage } from '../../services/message-favorites';
import type { ManualSessionEntry } from '../../services/manual-sessions';

export type SearchFilter = 'all' | 'messages' | 'favorites';
export type SearchResultKind = 'agent' | 'session' | 'message' | 'favorite';
export type SearchSectionKind = 'agents' | 'sessions' | 'messages' | 'favorites';
export type SearchDataSource = 'live' | 'cache';
export type SearchThreadLockedReason = 'gatewayConnections' | 'agents';
export type SearchLockedReason = SearchThreadLockedReason | 'messageHistory';
export type ResolveSearchThreadLockedReason = (
  connectionId: string,
  agentId: string,
) => SearchThreadLockedReason | null;

type SearchResultBase = Readonly<{
  id: string;
  kind: SearchResultKind;
  connectionId: string;
  agentId: string;
  sessionKey: string;
  title: string;
  subtitle?: string;
  /** Only the permitted, visible fragment that explains a content match. */
  match?: MatchExcerpt;
  /** Roster number, independent of which rows match this search. */
  agentNumber?: number;
  /** Only for namesakes. A project title must not inherit the Agent's number. */
  agentName?: string;
  updatedAt: number | null;
  source: SearchDataSource;
  lockedReason?: SearchLockedReason;
}>;

export type AgentSearchResult = SearchResultBase & Readonly<{
  kind: 'agent';
  /** The single shortcut also represents an exact, same-named session match. */
  mainSession?: boolean;
  draft?: boolean;
  /** Picks the official face for a product Agent, as on the roster. */
  backendKind: BackendKind;
  emoji?: string;
  avatarUrl?: string;
}>;

export type SessionSearchResult = SearchResultBase & Readonly<{
  kind: 'session';
  draft?: boolean;
}>;

export type MessageSearchResult = SearchResultBase & Readonly<{
  kind: 'message';
  messageId: string;
  text: string;
}>;

export type FavoriteSearchResult = SearchResultBase & Readonly<{
  kind: 'favorite';
  favoriteKey: string;
  messageId: string;
  text: string;
}>;

export type SearchResult =
  | AgentSearchResult
  | SessionSearchResult
  | MessageSearchResult
  | FavoriteSearchResult;

export type SearchSection = Readonly<{
  kind: SearchSectionKind;
  results: ReadonlyArray<SearchResult>;
}>;

export type CachedMessageMatches = Readonly<{
  meta: CachedSessionMeta;
  matches: ReadonlyArray<CachedMessage>;
}>;

export type SearchModelInput = Readonly<{
  query: string;
  filter?: SearchFilter;
  connections: ReadonlyArray<ConnectionDescriptor>;
  roster: ReadonlyArray<RosterConnectionGroup>;
  cachedSessions: ReadonlyArray<CachedSessionMeta>;
  messageMatches: ReadonlyArray<CachedMessageMatches>;
  favorites: ReadonlyArray<FavoritedMessage>;
  capabilitiesByConnection: Readonly<Record<string, Capabilities | undefined>>;
  isPro: boolean;
  manualSessions?: readonly ManualSessionEntry[];
  drafts?: { ids: ReadonlySet<string>; label: string; filter: string };
  resolveThreadLockedReason?: ResolveSearchThreadLockedReason;
  /** @deprecated Prefer resolveThreadLockedReason so connection and agent quota gates stay distinct. */
  canOpenThread?: (connectionId: string, agentId: string) => boolean;
}>;

export type SearchModel = Readonly<{
  query: string;
  filter: SearchFilter;
  sections: ReadonlyArray<SearchSection>;
  /** Every favorite, listed under an empty query: Search is the only place favorites can be browsed. */
  favorites: ReadonlyArray<FavoriteSearchResult>;
  availableResultCount: number;
  visibleResultCount: number;
}>;

export type SearchPageState =
  | 'loading'
  | 'empty'
  | 'error'
  | 'offline'
  | 'permission'
  | 'ready';

export type HighlightSegment = Readonly<{
  text: string;
  matched: boolean;
}>;

const SECTION_ORDER: ReadonlyArray<SearchSectionKind> = [
  'agents',
  'sessions',
  'messages',
  'favorites',
];

const RECENT_SEARCH_LIMIT = 8;
export const SEARCH_FILTER_THRESHOLD = 6;
/** Favorites shown under an empty query before the list expands. */
export const SEARCH_FAVORITES_PREVIEW_LIMIT = 5;

function normalizeQuery(value: string): string {
  return value.trim().toLocaleLowerCase();
}

function matchesQuery(query: string, ...values: ReadonlyArray<string | null | undefined>): boolean {
  return values.some((value) => value?.toLocaleLowerCase().includes(query));
}

function connectionMap(
  connections: ReadonlyArray<ConnectionDescriptor>,
  roster: ReadonlyArray<RosterConnectionGroup>,
): ReadonlyMap<string, ConnectionDescriptor> {
  const result = new Map(connections.map((connection) => [connection.id, connection]));
  for (const group of roster) result.set(group.connection.id, group.connection);
  return result;
}

function resultSort(left: SearchResult, right: SearchResult): number {
  return (right.updatedAt ?? 0) - (left.updatedAt ?? 0)
    || left.title.localeCompare(right.title)
    || left.id.localeCompare(right.id);
}

function resultKey(connectionId: string, suffix: string): string {
  return `${connectionId}:${suffix}`;
}

function hasCapability(
  capabilitiesByConnection: SearchModelInput['capabilitiesByConnection'],
  connectionId: string,
  capability: keyof Capabilities,
): boolean {
  return capabilitiesByConnection[connectionId]?.[capability] === true;
}

function threadLockReason(
  input: Pick<SearchModelInput, 'resolveThreadLockedReason' | 'canOpenThread'>,
  connectionId: string,
  agentId: string,
): SearchThreadLockedReason | undefined {
  if (input.resolveThreadLockedReason) {
    return input.resolveThreadLockedReason(connectionId, agentId) ?? undefined;
  }
  return input.canOpenThread && !input.canOpenThread(connectionId, agentId)
    ? 'agents'
    : undefined;
}

function threadLockProperties(
  input: Pick<SearchModelInput, 'resolveThreadLockedReason' | 'canOpenThread'>,
  connectionId: string,
  agentId: string,
): Readonly<{ lockedReason?: SearchThreadLockedReason }> {
  const lockedReason = threadLockReason(input, connectionId, agentId);
  return lockedReason ? { lockedReason } : {};
}

function historyLockReason(
  input: SearchModelInput, connectionId: string, agentId: string, sessionKey: string,
): SearchLockedReason | undefined {
  return threadLockReason(input, connectionId, agentId)
    ?? (!input.isPro && !isFreeSearchSession(input, connectionId, agentId, sessionKey) ? 'messageHistory' : undefined);
}

export const searchSessionId = (connectionId: string, agentId: string, sessionKey: string) =>
  'session:' + JSON.stringify([connectionId, agentId, sessionKey]);

function draftFor(input: SearchModelInput, group: RosterConnectionGroup, agentId: string, id: string) {
  if (group.source === 'cache' || !input.drafts?.ids.has(id)
    || !hasCapability(input.capabilitiesByConnection, group.connection.id, 'chat')
    || threadLockReason(input, group.connection.id, agentId)) return undefined;
  return input.drafts;
}

function buildAgentResults(
  input: SearchModelInput,
  query: string,
  connections: ReadonlyMap<string, ConnectionDescriptor>,
  labelFor: ReturnType<typeof rosterAgentLabels>,
): AgentSearchResult[] {
  const results = new Map<string, AgentSearchResult>();
  for (const group of input.roster) {
    if (!hasCapability(input.capabilitiesByConnection, group.connection.id, 'chat')) continue;
    for (const summary of group.agents) {
      const { agent } = summary;
      if (agent.connectionId !== group.connection.id) continue;
      // A chat-only Agent opens its main conversation from the Agent result.
      const draft = input.drafts && !hasCapability(input.capabilitiesByConnection, group.connection.id, 'sessions')
        ? draftFor(input, group, agent.agentId, searchSessionId(group.connection.id, agent.agentId, agent.mainSessionKey))
        : undefined;
      const name = numberedAgent(agent.name, labelFor(group.connection.id, agent.agentId)?.ordinal);
      if (!matchesQuery(query, draft?.label, draft?.filter, name, group.connection.label)) continue;
      const subtitle = connections.get(group.connection.id)?.label;
      const id = resultKey(group.connection.id, `agent:${agent.agentId}`);
      const result: AgentSearchResult = {
        id,
        kind: 'agent',
        connectionId: group.connection.id,
        backendKind: group.connection.backendKind,
        agentId: agent.agentId,
        sessionKey: agent.mainSessionKey,
        title: agent.name,
        subtitle: draft ? [draft.label, subtitle].filter(Boolean).join(' · ') : subtitle,
        ...(draft ? { draft: true } : {}),
        updatedAt: summary.lastActivityAt,
        source: group.source === 'cache' ? 'cache' : 'live',
        ...(agent.emoji ? { emoji: agent.emoji } : {}),
        ...(agent.avatarUrl ? { avatarUrl: agent.avatarUrl } : {}),
        ...threadLockProperties(input, group.connection.id, agent.agentId),
      };
      const previous = results.get(id);
      if (!previous || result.source === 'live' || (result.updatedAt ?? 0) > (previous.updatedAt ?? 0)) {
        results.set(id, result);
      }
    }
  }
  return [...results.values()];
}

function cachedSessionTitle(meta: CachedSessionMeta): string {
  return meta.sessionLabel?.trim() || meta.sessionKey;
}

function cachedAgentTitle(meta: CachedSessionMeta): string {
  return meta.agentName?.trim() || meta.agentId;
}

function buildChatResults(
  input: SearchModelInput,
  query: string,
  connections: ReadonlyMap<string, ConnectionDescriptor>,
  labelFor: ReturnType<typeof rosterAgentLabels>,
): { agents: AgentSearchResult[]; sessions: SessionSearchResult[] } {
  const agents = buildAgentResults(input, query, connections, labelFor);
  const results = new Map<string, SessionSearchResult>();
  const projects = new Set<string>();
  const find = literalMatches(input.query);
  const live = new Set<string>();

  for (const group of input.roster) {
    if (!hasCapability(input.capabilitiesByConnection, group.connection.id, 'sessions')) continue;
    const byConnection = matchesQuery(query, group.connection.label);
    for (const summary of group.agents) {
      if (summary.agent.connectionId !== group.connection.id) continue;
      const label = labelFor(group.connection.id, summary.agent.agentId);
      const name = numberedAgent(summary.agent.name, label?.ordinal);
      const access = threadLockProperties(input, group.connection.id, summary.agent.agentId);
      const projectNames = !access.lockedReason ? sessionProjectLabels(summary.agent, summary.sessions) : undefined;
      const canPreview = !access.lockedReason && hasCapability(input.capabilitiesByConnection, group.connection.id, 'history');
      for (const session of summary.sessions) {
        if (session.connectionId !== group.connection.id || session.agentId !== summary.agent.agentId) continue;
        const id = searchSessionId(group.connection.id, summary.agent.agentId, session.key);
        // A saved preview must not appear on a live conversation whose latest
        // line no longer matches, even when the saved row is visited first.
        if (group.source === 'live') {
          live.add(id);
          results.delete(id);
          projects.delete(id);
        } else if (live.has(id)) continue;
        const draft = draftFor(input, group, summary.agent.agentId, id);
        const project = session.project && (projectNames?.get(session.project.id)?.text ?? session.project.name);
        const byName = byConnection || matchesQuery(
          query,
          draft?.label,
          draft?.filter,
          session.title,
          project,
          name,
        );
        // We already have the exact Agent and session. Do not scan the whole
        // conversation list again for each row as a free user types.
        const match = !byName && canPreview && session.preview && (input.isPro || freeConversation(
          input, session.connectionId, session.agentId, session.key, summary.agent, session.kind,
        )) ? find.preview(formatSearchSnippet(session.preview)) : undefined;
        if (!byName && !match && !matchesQuery(query, session.key)) continue;
        if (session.project) projects.add(id);
        // A secondary chat can match only its connection. Keep that name
        // visible, even when its Agent doesn't need a number.
        const subtitle = draft || project || byConnection || connections.size > 1
          ? conversationSource({
            project, agent: summary.agent.name, connection: group.connection.label,
            showAgent: !label && session.title !== summary.agent.name,
          })
          : label ? group.connection.label : summary.agent.name;
        results.set(id, {
          id,
          kind: 'session',
          connectionId: group.connection.id,
          agentId: summary.agent.agentId,
          sessionKey: session.key,
          title: session.title,
          subtitle: draft ? [draft.label, subtitle].filter(Boolean).join(' · ') : subtitle,
          ...(match ? { match } : {}),
          ...(draft ? { draft: true } : {}),
          updatedAt: sessionActivityAt(session),
          source: group.source === 'cache' ? 'cache' : 'live',
          ...access,
        });
      }
    }
  }

  for (const meta of input.cachedSessions) {
    const connection = connections.get(meta.gatewayConfigId);
    if (!connection) continue;
    if (!hasCapability(input.capabilitiesByConnection, meta.gatewayConfigId, 'sessions')) continue;
    const id = searchSessionId(meta.gatewayConfigId, meta.agentId, meta.sessionKey);
    if (results.has(id) || live.has(id)) continue;
    const title = cachedSessionTitle(meta);
    const agentTitle = cachedAgentTitle(meta);
    const label = labelFor(meta.gatewayConfigId, meta.agentId);
    const byConnection = matchesQuery(query, connection.label);
    const byName = byConnection || matchesQuery(
      query,
      title,
      numberedAgent(label?.name ?? agentTitle, label?.ordinal),
    );
    const match = !byName && meta.lastMessagePreview
      && hasCapability(input.capabilitiesByConnection, meta.gatewayConfigId, 'history')
      && !historyLockReason(input, meta.gatewayConfigId, meta.agentId, meta.sessionKey)
      ? find.preview(formatSearchSnippet(meta.lastMessagePreview)) : undefined;
    if (!byName && !match && !matchesQuery(query, meta.sessionKey)) continue;
    const cached: SessionSearchResult = {
      id,
      kind: 'session',
      connectionId: meta.gatewayConfigId,
      agentId: meta.agentId,
      sessionKey: meta.sessionKey,
      title,
      subtitle: label || byConnection || connections.size > 1 || !meta.agentName?.trim()
        ? conversationSource({
          agent: meta.agentName?.trim() || '', connection: connection.label,
          showAgent: !label && title !== agentTitle,
        })
        : agentTitle,
      ...(match ? { match } : {}),
      updatedAt: meta.lastMessageMs ?? meta.updatedAt,
      source: 'cache',
      ...threadLockProperties(input, meta.gatewayConfigId, meta.agentId),
    };
    results.set(id, cached);
  }

  // Agent and main session both open Thread. Compare after the cache merge
  // so an older label cannot reintroduce the same destination.
  const shortcuts = agents.map(agent => {
    const id = searchSessionId(agent.connectionId, agent.agentId, agent.sessionKey);
    const session = results.get(id);
    if (!session?.sessionKey || agent.draft || session.draft || projects.has(id)) return agent;
    if (session.source !== agent.source || session.lockedReason !== agent.lockedReason
      || session.title !== agent.title || session.title === session.sessionKey) return agent;
    results.delete(id);
    return { ...agent, mainSession: true, updatedAt: session.updatedAt };
  });
  return {
    agents: shortcuts.sort(resultSort),
    sessions: [...results.values()].sort(resultSort),
  };
}

export function isFreeSearchSession(input: Pick<SearchModelInput, 'roster' | 'manualSessions'>, connectionId: string, agentId: string, sessionKey: string): boolean {
  const agent = input.roster.find((group) => group.connection.id === connectionId)
    ?.agents.find((row) => row.agent.connectionId === connectionId && row.agent.agentId === agentId);
  const session = agent?.sessions.find(row => row.key === sessionKey && row.connectionId === connectionId && row.agentId === agentId);
  return freeConversation(input, connectionId, agentId, sessionKey, agent?.agent, session?.kind);
}

function freeConversation(
  input: Pick<SearchModelInput, 'manualSessions'>, connectionId: string, agentId: string,
  sessionKey: string, agent?: AgentDescriptor, kind?: string,
): boolean {
  return isFreeConversation({
    entryMode: agent?.entryMode,
    sessionKey,
    mainSessionKey: agent?.mainSessionKey,
    kind,
  }) || Boolean(input.manualSessions?.some(entry =>
    entry.connectionId === connectionId && entry.agentId === agentId && entry.key === sessionKey));
}

// The cache can match a tool's summary even when the row also has body text.
// Navigation uses the message id, so the row only needs the matching line.
function resultText(find: ReturnType<typeof literalMatches>, message: CachedMessage | FavoritedMessage): {
  text: string; match?: MatchExcerpt;
} {
  let text = '';
  for (const [index, field] of [message.text, message.toolSummary, message.toolName].entries()) {
    const line = field && formatSearchSnippet(field, index === 0 && message.role === 'user');
    if (!line) continue;
    text ||= line;
    const match = find.preview(line);
    if (match) return { text: match.before + match.hit + match.after, match };
  }
  return { text };
}

function buildMessageResults(
  input: SearchModelInput,
  query: string,
  connections: ReadonlyMap<string, ConnectionDescriptor>,
): MessageSearchResult[] {
  const results = new Map<string, MessageSearchResult>();
  const find = literalMatches(input.query);
  for (const group of input.messageMatches) {
    const { meta } = group;
    if (!connections.has(meta.gatewayConfigId)) continue;
    if (!hasCapability(input.capabilitiesByConnection, meta.gatewayConfigId, 'history')) continue;
    for (const message of group.matches) {
      if (!matchesQuery(query, message.text, message.toolName, message.toolSummary)) continue;
      const id = resultKey(
        meta.gatewayConfigId,
        `message:${meta.sessionKey}:${message.id}`,
      );
      const lockedReason = historyLockReason(input, meta.gatewayConfigId, meta.agentId, meta.sessionKey);
      const body = lockedReason ? undefined : resultText(find, message);
      if (body && !body.match) continue;
      results.set(id, {
        id,
        kind: 'message',
        connectionId: meta.gatewayConfigId,
        agentId: meta.agentId,
        sessionKey: meta.sessionKey,
        title: meta.sessionLabel?.trim() || meta.agentName?.trim() || meta.agentId,
        subtitle: connections.get(meta.gatewayConfigId)?.label,
        updatedAt: message.timestampMs ?? meta.lastMessageMs ?? meta.updatedAt,
        source: 'cache',
        messageId: message.id,
        ...(body ?? { lockedReason, text: '' }),
      });
    }
  }
  return [...results.values()].sort(resultSort);
}

function buildFavoriteResults(
  input: SearchModelInput,
  query: string,
  connections: ReadonlyMap<string, ConnectionDescriptor>,
): FavoriteSearchResult[] {
  const results = new Map<string, FavoriteSearchResult>();
  const find = literalMatches(input.query);
  for (const favorite of input.favorites) {
    if (!connections.has(favorite.gatewayConfigId)) continue;
    if (!hasCapability(input.capabilitiesByConnection, favorite.gatewayConfigId, 'history')) continue;
    const byName = !query || matchesQuery(
      query, favorite.agentName, favorite.sessionLabel, connections.get(favorite.gatewayConfigId)?.label,
    );
    if (!byName && !matchesQuery(query, favorite.text, favorite.toolName, favorite.toolSummary)) continue;
    const id = resultKey(favorite.gatewayConfigId, `favorite:${favorite.favoriteKey}`);
    const lockedReason = historyLockReason(input, favorite.gatewayConfigId, favorite.agentId, favorite.sessionKey);
    const body = lockedReason ? undefined : resultText(find, favorite);
    if (body && !byName && !body.match) continue;
    results.set(id, {
      id,
      kind: 'favorite',
      connectionId: favorite.gatewayConfigId,
      agentId: favorite.agentId,
      sessionKey: favorite.sessionKey,
      title: favorite.sessionLabel?.trim() || favorite.agentName?.trim() || favorite.agentId,
      subtitle: connections.get(favorite.gatewayConfigId)?.label,
      updatedAt: favorite.timestampMs ?? favorite.favoritedAt,
      source: 'cache',
      favoriteKey: favorite.favoriteKey,
      messageId: favorite.messageId,
      ...(body ?? { lockedReason, text: '' }),
    });
  }
  return [...results.values()].sort(resultSort);
}

function sectionVisible(filter: SearchFilter, section: SearchSectionKind): boolean {
  if (filter === 'messages') return section === 'messages';
  if (filter === 'favorites') return section === 'favorites';
  return true;
}

export function buildSearchModel(input: SearchModelInput): SearchModel {
  const query = normalizeQuery(input.query);
  const filter = input.filter ?? 'all';
  const connections = connectionMap(input.connections, input.roster);
  const labelFor = rosterAgentLabels(input.roster);
  function labeled<T extends SearchResult>(result: T): T {
    const label = labelFor(result.connectionId, result.agentId);
    return label ? { ...result, agentName: label.name, agentNumber: label.ordinal } : result;
  }
  if (!query) {
    return Object.freeze({
      query,
      filter,
      sections: Object.freeze([]),
      favorites: Object.freeze(buildFavoriteResults(input, query, connections).map(labeled)),
      availableResultCount: 0,
      visibleResultCount: 0,
    });
  }

  const bySection: Readonly<Record<SearchSectionKind, ReadonlyArray<SearchResult>>> = {
    ...buildChatResults(input, query, connections, labelFor),
    messages: buildMessageResults(input, query, connections),
    favorites: buildFavoriteResults(input, query, connections),
  };
  const availableResultCount = SECTION_ORDER.reduce(
    (count, section) => count + bySection[section].length,
    0,
  );
  const sections = SECTION_ORDER
    .filter((section) => sectionVisible(filter, section) && bySection[section].length > 0)
    .map((section) => Object.freeze({
      kind: section,
      results: Object.freeze(bySection[section].map(labeled)),
    }));

  return Object.freeze({
    query,
    filter,
    sections: Object.freeze(sections),
    favorites: Object.freeze([]),
    availableResultCount,
    visibleResultCount: sections.reduce((count, section) => count + section.results.length, 0),
  });
}

export function resolveSearchPageState(input: Readonly<{
  initialized: boolean;
  permitted: boolean;
  loading: boolean;
  offline: boolean;
  errorCode?: string | null;
  visibleResultCount: number;
  recentSearchCount: number;
  favoriteCount: number;
  hasQuery: boolean;
}>): SearchPageState {
  if (!input.permitted) return 'permission';
  if (!input.initialized || input.loading) return 'loading';
  if (input.errorCode) return 'error';
  if (input.offline) return 'offline';
  const emptyPage = input.hasQuery
    ? input.visibleResultCount === 0
    : input.recentSearchCount === 0 && input.favoriteCount === 0;
  if (emptyPage) return 'empty';
  return 'ready';
}

export function normalizeRecentSearches(
  searches: ReadonlyArray<string>,
  limit = RECENT_SEARCH_LIMIT,
): ReadonlyArray<string> {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const search of searches) {
    const trimmed = search.trim();
    const normalized = normalizeQuery(trimmed);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(trimmed);
    if (result.length >= Math.max(0, limit)) break;
  }
  return Object.freeze(result);
}

export function addRecentSearch(
  searches: ReadonlyArray<string>,
  query: string,
  limit = RECENT_SEARCH_LIMIT,
): ReadonlyArray<string> {
  return normalizeRecentSearches([query, ...searches], limit);
}

export function shouldShowSearchFilters(availableResultCount: number): boolean {
  return availableResultCount > SEARCH_FILTER_THRESHOLD;
}

export function splitHighlightSegments(value: string, query: string): ReadonlyArray<HighlightSegment> {
  const term = query.trim();
  const segments: HighlightSegment[] = [];
  let cursor = 0;
  for (const matchIndex of literalMatches(term).latest(value, value.length)) {
    if (matchIndex > cursor) {
      segments.push({ text: value.slice(cursor, matchIndex), matched: false });
    }
    const end = matchIndex + term.length;
    segments.push({ text: value.slice(matchIndex, end), matched: true });
    cursor = end;
  }
  if (cursor < value.length || !segments.length) segments.push({ text: value.slice(cursor), matched: false });
  return Object.freeze(segments);
}
