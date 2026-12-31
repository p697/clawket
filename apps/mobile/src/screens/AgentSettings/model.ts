import type {
  AgentDescriptor,
  Capabilities,
  ConnectionDescriptor,
  ConnectionState,
} from '@clawket/agent-protocol';
import type { AgentSettingsSection } from '../../navigation/root-stack';
import { BACKEND_LABELS } from '../AccountSettings/model';
import { heartbeatMinutesAgo } from '../../utils/console-heartbeat';
import { formatCompactTokenCount } from '../../utils/usage-format';

export type AgentSettingsPageState =
  | 'loading'
  | 'empty'
  | 'error'
  | 'offline'
  | 'permission'
  | 'ready';

export type AgentSettingsSummary = Readonly<{
  modelCount?: number;
  installedSkillCount?: number;
  cronJobCount?: number;
  /** Failed jobs not yet seen on the Runs tab: a notification count, not the number of failing jobs. */
  cronFailureCount?: number;
  hasCronFailure?: boolean;
  fileCount?: number;
  /** Undefined when the backend reports no reliable dollar figure for today. */
  todayCostUsd?: number;
  todayTokens?: number;
  todayCostMode?: 'currency' | 'included' | 'estimated' | 'actual' | 'unknown' | 'mixed';
  lastHeartbeatAt?: number | null;
  toolCount?: number;
  pendingConnectionCount?: number;
}>;

export type AgentSettingsStatId = 'cron' | 'usage';

export type AgentSettingsStatDetail = Readonly<{
  key: '{{count}} failed' | 'Partial' | 'Estimated' | 'Unpriced' | 'Included';
  params: Readonly<Record<string, string | number>>;
  tone: 'bad' | 'neutral';
}>;

/** A tappable number card on the profile: one value, one label, at most one status caption. */
export type AgentSettingsStatDescriptor = Readonly<{
  id: AgentSettingsStatId;
  section: AgentSettingsStatId;
  title: string;
  value?: string;
  detail?: AgentSettingsStatDetail;
  attention: boolean;
  locked: boolean;
}>;

export type AgentSettingsRowDescriptor = Readonly<{
  id: Exclude<AgentSettingsSection, 'identity' | AgentSettingsStatId>;
  section: Exclude<AgentSettingsSection, 'identity' | AgentSettingsStatId>;
  title: string;
  value?: string;
  attention: boolean;
  locked: boolean;
}>;

export type AgentSettingsGroupDescriptor = Readonly<{
  id: 'manage' | 'connection';
  rows: ReadonlyArray<AgentSettingsRowDescriptor>;
}>;

export type AgentSettingsModel = Readonly<{
  identity: Readonly<{
    name: string;
    /** Product the Agent lives on; rendered as the avatar's corner mark, never as a text line. */
    backend: ConnectionDescriptor['backendKind'];
    backendLabel: string;
    /** Whole minutes since the last heartbeat, or null when the backend reports none. */
    activeMinutesAgo: number | null;
    editable: boolean;
    locked: boolean;
  }>;
  stats: ReadonlyArray<AgentSettingsStatDescriptor>;
  groups: ReadonlyArray<AgentSettingsGroupDescriptor>;
}>;

export type BuildAgentSettingsModelInput = Readonly<{
  connection: ConnectionDescriptor;
  agent: AgentDescriptor;
  capabilities: Capabilities;
  connectionState: ConnectionState;
  permissionDenied?: boolean;
  summary?: AgentSettingsSummary;
  /** Agents on this connection; the Gateway heartbeat is global, so it only describes a lone Agent. */
  agentCount?: number;
  now?: number;
}>;

type Gate = Readonly<{
  capabilities?: ReadonlyArray<keyof Capabilities>;
  capabilityMode?: 'all' | 'any';
}>;

type RowDefinition = Gate & Readonly<{
  id: AgentSettingsRowDescriptor['id'];
  title: string;
  value: (
    summary: AgentSettingsSummary,
    connectionState: ConnectionState,
  ) => string | undefined;
  attention?: (
    summary: AgentSettingsSummary,
    connectionState: ConnectionState,
  ) => boolean;
}>;

type StatDefinition = Gate & Readonly<{
  id: AgentSettingsStatId;
  title: (summary: AgentSettingsSummary) => string;
  value: (summary: AgentSettingsSummary) => string | undefined;
  detail?: (summary: AgentSettingsSummary) => AgentSettingsStatDetail | undefined;
  attention?: (summary: AgentSettingsSummary) => boolean;
}>;

const CONNECTION_STATE_LABELS: Readonly<Record<ConnectionState, string>> = {
  idle: 'Offline',
  connecting: 'Connecting',
  handshaking: 'Connecting',
  ready: 'Online',
  reconnecting: 'Offline',
  offline: 'Offline',
  error: 'Offline',
};

/** The two numbers worth reading at a glance; everything else is a row. */
const STATS: ReadonlyArray<StatDefinition> = [
  {
    id: 'cron',
    capabilities: ['cron'],
    title: () => 'Cron jobs',
    value: (summary) => formatCount(summary.cronJobCount),
    detail: (summary) => {
      const failed = formatCount(summary.cronFailureCount);
      return failed && failed !== '0'
        ? { key: '{{count}} failed', params: { count: Number(failed) }, tone: 'bad' }
        : undefined;
    },
    attention: (summary) => summary.hasCronFailure === true || (summary.cronFailureCount ?? 0) > 0,
  },
  {
    id: 'usage',
    capabilities: ['usage'],
    // Dollars only: a token caption competed with the amount for the card's width and both got
    // ellipsised once the day's usage was non-trivial. Tokens remain the fallback headline number.
    title: (summary) => (formatUsd(summary.todayCostUsd) === undefined && formatTokens(summary.todayTokens) !== undefined
      ? 'Tokens today'
      : 'Cost today'),
    value: (summary) => formatUsd(summary.todayCostUsd) ?? formatTokens(summary.todayTokens),
    detail: (summary) => {
      const key = summary.todayCostMode === 'mixed' ? 'Partial'
        : summary.todayCostMode === 'estimated' ? 'Estimated'
          : summary.todayCostMode === 'unknown' ? 'Unpriced'
            : summary.todayCostMode === 'included' ? 'Included' : undefined;
      return key ? { key, params: {}, tone: 'neutral' } : undefined;
    },
  },
];

/**
 * How often each page is opened, most first (12 weeks of `settings_row_opened`,
 * 2026-12). The cards above already open Cron jobs and Usage, so neither has a
 * second entry here.
 */
const OPENCLAW_ORDER = ['openclaw', 'channels-devices', 'tools', 'files', 'logs', 'skills', 'models', 'plugins'] as const;
const DEFAULT_ORDER = ['models', 'files', 'skills', 'tools', 'plugins', 'openclaw', 'channels-devices', 'logs'] as const;
type ManageRowId = typeof OPENCLAW_ORDER[number];

const MANAGE_ROWS: Readonly<Record<ManageRowId, RowDefinition>> = {
  openclaw: { id: 'openclaw', title: 'Configuration', capabilities: ['configManage'], value: () => undefined },
  'channels-devices': {
    id: 'channels-devices',
    title: 'Channels & devices',
    capabilities: ['channels', 'devices', 'nodes'],
    capabilityMode: 'any',
    value: (summary) => summary.pendingConnectionCount
      ? formatCount(summary.pendingConnectionCount)
      : undefined,
    attention: (summary) => (summary.pendingConnectionCount ?? 0) > 0,
  },
  tools: {
    id: 'tools',
    title: 'Tools',
    capabilities: ['tools', 'profileManagement'],
    capabilityMode: 'any',
    value: (summary) => formatCount(summary.toolCount),
  },
  files: {
    id: 'files',
    title: 'Memory & files',
    capabilities: ['files', 'profileManagement'],
    capabilityMode: 'any',
    value: (summary) => formatCount(summary.fileCount),
  },
  // Pro gates the live tail inside the page (last-step gate), not the row.
  logs: { id: 'logs', title: 'Logs', capabilities: ['logs'], value: () => undefined },
  skills: {
    id: 'skills',
    title: 'Skills',
    capabilities: ['skills'],
    value: (summary) => formatCount(summary.installedSkillCount),
  },
  models: { id: 'models', title: 'Models', capabilities: ['models'], value: (summary) => formatCount(summary.modelCount) },
  plugins: { id: 'plugins', title: 'Plugins', capabilities: ['profileManagement'], value: () => undefined },
};

/** The computer behind the Agent, alone at the end (owner request 2026-09-19). */
const CONNECTION_ROW: RowDefinition = {
  id: 'connection',
  title: 'Connection settings',
  value: (_summary, connectionState) => CONNECTION_STATE_LABELS[connectionState],
  attention: (_summary, connectionState) => connectionState !== 'ready',
};

export function resolveAgentSettingsPageState(input: Readonly<{
  initialized: boolean;
  hasAgent: boolean;
  connectionState: ConnectionState;
  permissionDenied?: boolean;
  hasError?: boolean;
}>): AgentSettingsPageState {
  if (!input.initialized) return 'loading';
  if (!input.hasAgent) return 'empty';
  if (input.permissionDenied) return 'permission';
  if (input.hasError || input.connectionState === 'error') return 'error';
  if (input.connectionState !== 'ready') return 'offline';
  return 'ready';
}

export function buildAgentSettingsModel(
  input: BuildAgentSettingsModelInput,
): AgentSettingsModel {
  const summary = input.summary ?? {};
  const permissionDenied = input.permissionDenied === true;
  const backendLabel = BACKEND_LABELS[input.connection.backendKind];

  return {
    identity: {
      name: input.agent.name,
      backend: input.connection.backendKind,
      backendLabel,
      activeMinutesAgo: input.capabilities.heartbeat && (input.agentCount ?? 1) <= 1
        ? heartbeatMinutesAgo(summary.lastHeartbeatAt, input.now ?? Date.now())
        : null,
      editable: (input.capabilities.agentEdit || input.capabilities.agentCreate) && !permissionDenied,
      locked: permissionDenied,
    },
    stats: STATS
      .filter((definition) => isDefinitionVisible(definition, input.capabilities))
      .map((definition) => ({
        id: definition.id,
        section: definition.id,
        title: definition.title(summary),
        value: definition.value(summary),
        detail: definition.detail?.(summary),
        attention: definition.attention?.(summary) ?? false,
        locked: permissionDenied,
      })),
    groups: ([
      ['manage', (input.connection.backendKind === 'openclaw' ? OPENCLAW_ORDER : DEFAULT_ORDER).map((id) => MANAGE_ROWS[id])],
      ['connection', [CONNECTION_ROW]],
    ] as const).map(([id, definitions]) => ({
      id,
      rows: buildRows(definitions, input.capabilities, summary, input.connectionState, permissionDenied),
    })).filter((group) => group.rows.length > 0),
  };
}

function buildRows(
  definitions: ReadonlyArray<RowDefinition>,
  capabilities: Capabilities,
  summary: AgentSettingsSummary,
  connectionState: ConnectionState,
  permissionDenied: boolean,
): ReadonlyArray<AgentSettingsRowDescriptor> {
  return definitions
    .filter((definition) => isDefinitionVisible(definition, capabilities))
    .map((definition) => ({
      id: definition.id,
      section: definition.id,
      title: capabilities.profileManagement && definition.id === 'tools' ? 'MCP' : definition.title,
      value: definition.value(summary, connectionState),
      attention: definition.attention?.(summary, connectionState) ?? false,
      locked: permissionDenied,
    }));
}

function isDefinitionVisible(
  definition: Gate,
  capabilities: Capabilities,
): boolean {
  if (!definition.capabilities) return true;
  const values = definition.capabilities.map((capability) => capabilities[capability]);
  return definition.capabilityMode === 'any'
    ? values.some(Boolean)
    : values.every(Boolean);
}

function cleanValue(value: string | undefined): string | undefined {
  const cleaned = value?.trim();
  return cleaned ? cleaned : undefined;
}

export function formatCount(value: number | undefined): string | undefined {
  if (value === undefined || !Number.isFinite(value)) return undefined;
  return String(Math.max(0, Math.trunc(value)));
}

export function formatUsd(value: number | undefined): string | undefined {
  if (value === undefined || !Number.isFinite(value)) return undefined;
  const normalized = Math.max(0, value);
  if (normalized > 0 && normalized < 0.01) return '<$0.01';
  return `$${normalized.toFixed(2)}`;
}

export function formatTokens(value: number | undefined): string | undefined {
  if (value === undefined || !Number.isFinite(value)) return undefined;
  return formatCompactTokenCount(Math.max(0, Math.trunc(value)));
}
