import type { TFunction } from 'i18next';
import type { RunActivity } from '../../connection/run-activity';
import { sessionActivityAt, type BackendKind, type SessionDescriptor } from '@clawket/agent-protocol';
import { compareAgentSummaries, type RosterConnectionGroup } from '../../connection';
import { formatPreviewLine } from '@clawket/inbox';
import { sessionTitle } from '../../chat/inbox-rows';
import { rosterAgentNumbers } from '../../chat/rosterLabels';
import { cronSessionName } from '../../utils/chat-message';

export type RosterDisplayRow = Readonly<{
  key: string;
  kind: 'agent' | 'pinned_session' | 'conversation';
  connectionId: string;
  /** The row's product: it picks the official face or corner mark on the avatar. */
  backendKind: BackendKind;
  agentId: string;
  sessionKey: string;
  name: string;
  sourceNames?: readonly string[];
  /** Chats only. Never used to identify or authorize a session. */
  connectionLabel?: string;
  sessionPinned?: boolean;
  avatarName?: string;
  /** Display hints only. Keep the original name for edits, avatars and navigation. */
  agentNumber?: number;
  recipient?: string;
  recipientOrdinal?: number;
  emoji?: string;
  avatarUrl?: string;
  preview?: string;
  sessionKind?: SessionDescriptor['kind'];
  /** A conversation row's platform and project, which pick its badge glyph. */
  sessionChannel?: string;
  sessionProject?: boolean;
  /** Latest human activity; both the row's time label and its position come from it. */
  lastActivityAt: number | null;
  syncedAt: number | null;
  unreadCount: number;
  attention: SessionDescriptor['attention'];
  activity?: RunActivity['phase'];
  working: boolean;
  cached: boolean;
  locked: boolean;
  /** Only a currently usable conversation. Does not grant permission to send. */
  canCompose?: boolean;
  agentPinned: boolean;
  allowedActions?: SessionDescriptor['allowedActions'];
}>;

/** As in the Session Panel: a scheduled run loses the Gateway's prefix, and no conversation shows its key. */
export function rosterRowName(row: RosterDisplayRow, t: TFunction<'common'>): string {
  if (row.kind === 'agent') return row.name;
  if (row.sessionKind !== 'cron') return row.name === row.sessionKey ? t('New session') : row.name;
  const name = row.kind === 'pinned_session' ? cronSessionName(row.name) : '';
  return name ? t('Scheduled task: {{name}}', { name }) : t('Scheduled task');
}

export type RosterPageState =
  | 'loading'
  | 'empty'
  | 'error'
  | 'offline'
  | 'permission'
  | 'ready';

export type RosterModelOptions = Readonly<{
  runActivities?: ReadonlyArray<RunActivity>;
  pinnedSessionKeys?: Readonly<Record<string, ReadonlyArray<string>>>;
  agentPreferences?: Readonly<Record<string, Readonly<{
    agentPinned: boolean;
  }>>>;
  canAccessAgent?: (connectionId: string, agentId: string) => boolean;
}>;

function buildPinnedRows(
  group: RosterConnectionGroup,
  agent: RosterConnectionGroup['agents'][number]['agent'],
  sessions: ReadonlyArray<SessionDescriptor>,
  pinnedKeys: ReadonlyArray<string>,
  locked: boolean,
  agentPinned: boolean,
): RosterDisplayRow[] {
  const cached = group.source === 'cache';
  const rank = new Map(pinnedKeys.map((key, index) => [key, index]));
  return sessions
    .filter((session) => rank.has(session.key) && session.allowedActions.pin)
    .sort((a, b) => (
      (rank.get(a.key) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b.key) ?? Number.MAX_SAFE_INTEGER)
      || (sessionActivityAt(b) ?? 0) - (sessionActivityAt(a) ?? 0)
      || a.key.localeCompare(b.key)
    ))
    .map((session) => ({
      key: `session:${group.connection.id}:${session.key}`,
      kind: 'pinned_session' as const,
      connectionId: group.connection.id,
      backendKind: group.connection.backendKind,
      agentId: agent.agentId,
      sessionKey: session.key,
      name: sessionTitle(session),
      avatarName: agent.name,
      ...(agent.emoji ? { emoji: agent.emoji } : {}),
      ...(agent.avatarUrl ? { avatarUrl: agent.avatarUrl } : {}),
      ...optionalPreview(session.preview),
      sessionKind: session.kind,
      ...(session.channel?.trim() ? { sessionChannel: session.channel.trim() } : {}),
      ...(session.project ? { sessionProject: true } : {}),
      lastActivityAt: sessionActivityAt(session),
      syncedAt: cached ? group.syncedAt : null,
      unreadCount: 0,
      attention: cached ? null : session.attention,
      working: cached ? false : session.hasActiveRun,
      cached,
      locked,
      agentPinned,
      allowedActions: { ...session.allowedActions },
    }));
}

/** List rows show one plain line: Markdown markers from raw message text are dropped. */
function optionalPreview(text: string | undefined): { preview?: string } {
  const preview = formatPreviewLine(text);
  return preview ? { preview } : {};
}

function isAgentPinned(
  connectionId: string,
  preferences: RosterModelOptions['agentPreferences'],
  agentId: string,
): boolean {
  return preferences?.[`${connectionId}:${agentId}`]?.agentPinned === true;
}

/** Global Agent order; pinned child sessions stay with their owning Agent. */
export function buildRosterRows(
  groups: ReadonlyArray<RosterConnectionGroup>,
  options: RosterModelOptions = {},
): ReadonlyArray<RosterDisplayRow> {
  const canAccessAgent = options.canAccessAgent ?? (() => true);
  const rows: RosterDisplayRow[] = [];
  const agentNumber = rosterAgentNumbers(groups);

  const agents = groups.flatMap((group) => group.agents.map((summary) => ({ group, summary })));
  agents.sort((left, right) => (
    Number(isAgentPinned(right.group.connection.id, options.agentPreferences, right.summary.agent.agentId))
      - Number(isAgentPinned(left.group.connection.id, options.agentPreferences, left.summary.agent.agentId))
    || compareAgentSummaries(left.summary, right.summary)
  ));
  for (const { group, summary } of agents) {
    const cached = group.source === 'cache';
    const { agent } = summary;
    const preferences = options.agentPreferences?.[
      `${group.connection.id}:${agent.agentId}`
    ];
    const locked = !canAccessAgent(group.connection.id, agent.agentId);
    const activity = !cached ? options.runActivities?.find((item) => item.connectionId === group.connection.id
      && (item.sessionKey === agent.mainSessionKey || (item.sessionKey === 'main' && agent.isMain) || summary.sessions.some((session) => session.key === item.sessionKey)))?.phase : undefined;
    rows.push({
      key: `agent:${group.connection.id}:${agent.agentId}`,
      kind: 'agent',
      connectionId: group.connection.id,
      backendKind: group.connection.backendKind,
      agentId: agent.agentId,
      sessionKey: agent.mainSessionKey,
      name: agent.name,
      avatarName: agent.name,
      agentNumber: agentNumber(group.connection.id, agent.agentId),
      ...(agent.emoji ? { emoji: agent.emoji } : {}),
      ...(agent.avatarUrl ? { avatarUrl: agent.avatarUrl } : {}),
      ...optionalPreview(summary.preview),
      lastActivityAt: summary.lastActivityAt,
      syncedAt: cached ? group.syncedAt : null,
      unreadCount: cached ? 0 : summary.unreadCount,
      attention: cached ? null : summary.attention,
      activity,
      working: cached ? false : Boolean(activity) || summary.sessions.some((session) => session.hasActiveRun),
      cached,
      locked,
      agentPinned: preferences?.agentPinned === true,
    });
    rows.push(...buildPinnedRows(
      group,
      agent,
      summary.sessions,
      options.pinnedSessionKeys?.[`${group.connection.id}:${agent.agentId}`] ?? [],
      locked,
      preferences?.agentPinned === true,
    ));
  }

  return Object.freeze(rows);
}

/**
 * Whether Agent rows carry their backend's corner mark (owner decision 2026-09-27): only when the
 * roster mixes two or more backends. Counting backends rather than connections keeps a roster of
 * several OpenClaw Gateways unmarked — every mark would be the same crab and tell nothing apart.
 */
export function resolveRosterBackendMarks(rows: ReadonlyArray<Pick<RosterDisplayRow, 'backendKind'>>): boolean {
  return new Set(rows.map((row) => row.backendKind)).size >= 2;
}

/** Product names are brand names in every language; the local model has no brand. */
const BACKEND_NAMES: Readonly<Record<BackendKind, string | null>> = {
  openclaw: 'OpenClaw',
  hermes: 'Hermes',
  pi: 'Pi',
  codex: 'Codex',
  'claude-code': 'Claude Code',
  'deepseek-harness': 'DeepSeek Harness',
  'local-model': null,
};

/**
 * The backend a screen reader adds after the Agent's name when the roster shows backend marks,
 * unless the name already says it ("Claude Code", "Pi · project").
 */
export function rosterBackendAccessibilityName(row: Pick<RosterDisplayRow, 'backendKind' | 'name'>): string | null {
  const brand = BACKEND_NAMES[row.backendKind];
  if (!brand) return null;
  return row.name.toLocaleLowerCase().startsWith(brand.toLocaleLowerCase()) ? null : brand;
}

const NO_LIVE_CONNECTIONS: ReadonlySet<string> = new Set();

/**
 * The connections whose rows carry the live dot (owner decisions 2026-09-26
 * and 2026-12-14): every computer the phone is connected to right now, the
 * active connection and the ones kept live beside it. The dot tells their
 * Agents apart from saved rows, so a roster drawn from a single connection
 * shows none. The recovery window keeps the active connection's dot steady
 * while the header reports the reconnect; offline, paused or still connecting
 * shows none.
 */
export function resolveRosterLiveConnectionIds(input: Readonly<{
  rows: ReadonlyArray<Pick<RosterDisplayRow, 'connectionId'>>;
  activeConnectionId: string | null;
  activeState: string;
  recovering: boolean;
  offline: boolean;
  watchedConnectionIds?: ReadonlyArray<string>;
}>): ReadonlySet<string> {
  const connectionIds = new Set(input.rows.map((row) => row.connectionId));
  if (connectionIds.size < 2) return NO_LIVE_CONNECTIONS;
  const live = new Set<string>();
  const { activeConnectionId } = input;
  if (activeConnectionId && !input.offline && (input.activeState === 'ready' || input.recovering)
    && connectionIds.has(activeConnectionId)) live.add(activeConnectionId);
  for (const id of input.watchedConnectionIds ?? []) {
    if (connectionIds.has(id)) live.add(id);
  }
  return live.size ? live : NO_LIVE_CONNECTIONS;
}

export function resolveRosterPageState(input: Readonly<{
  initialized: boolean;
  connectionCount: number;
  rowCount: number;
  activeState: string;
  hasError: boolean;
  allRowsLocked?: boolean;
  /** The active connection has not delivered a live roster yet (first connect without a cache). */
  awaitingRoster?: boolean;
}>): RosterPageState {
  if (!input.initialized) return 'loading';
  // Never claim "no agents" while the first roster is still on its way.
  if (input.awaitingRoster && input.rowCount === 0 && !input.hasError
    && (input.activeState === 'connecting' || input.activeState === 'handshaking' || input.activeState === 'ready')) return 'loading';
  if (input.connectionCount === 0 || input.rowCount === 0) return 'empty';
  if (input.allRowsLocked) return 'permission';
  if (input.activeState === 'offline' || input.activeState === 'reconnecting') return 'offline';
  if (input.hasError) return 'error';
  return 'ready';
}
