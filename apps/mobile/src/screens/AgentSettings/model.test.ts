import {
  CAPABILITY_MATRIX,
  type AgentDescriptor,
  type Capabilities,
  type ConnectionDescriptor,
} from '@clawket/agent-protocol';
import {
  buildAgentSettingsModel,
  formatCount,
  formatTokens,
  formatUsd,
  resolveAgentSettingsPageState,
} from './model';

const NOW = new Date(2026, 8, 11, 12, 0, 0).getTime();

it('does not round a real sub-cent cost down to free', () => {
  expect(formatUsd(0.004)).toBe('<$0.01');
  expect(formatUsd(0)).toBe('$0.00');
});

const TRANSPORT_BY_BACKEND: Readonly<Record<ConnectionDescriptor['backendKind'], ConnectionDescriptor['transportKind']>> = {
  openclaw: 'relay',
  hermes: 'relay',
  'local-model': 'relay', pi: 'relay', codex: 'relay', 'claude-code': 'relay', 'deepseek-harness': 'relay',
};

const MAIN_SESSION_BY_BACKEND: Readonly<Record<ConnectionDescriptor['backendKind'], string>> = {
  openclaw: 'agent:main:main',
  hermes: 'main',
  'local-model': 'main', pi: 'pi-session', codex: 'pi-session', 'claude-code': 'claude-session', 'deepseek-harness': 'dsh-session',
};

function connection(
  backendKind: ConnectionDescriptor['backendKind'] = 'openclaw',
): ConnectionDescriptor {
  return {
    id: `connection-${backendKind}`,
    backendKind,
    transportKind: TRANSPORT_BY_BACKEND[backendKind],
    label: 'Studio',
    createdAt: 1,
    isFreeSlot: true,
  };
}

function agent(backendKind: ConnectionDescriptor['backendKind'] = 'openclaw'): AgentDescriptor {
  return {
    connectionId: `connection-${backendKind}`,
    agentId: 'main',
    name: 'Lucy',
    emoji: 'L',
    isMain: true,
    mainSessionKey: MAIN_SESSION_BY_BACKEND[backendKind],
  };
}

function capabilities(
  backendKind: keyof typeof CAPABILITY_MATRIX,
  patch: Partial<Capabilities> = {},
): Capabilities {
  return { ...CAPABILITY_MATRIX[backendKind], ...patch };
}

describe('Agent settings descriptor model', () => {
  it('builds the stat cards and the connection group for OpenClaw and locks Pro rows', () => {
    const input = {
      connection: connection(),
      agent: agent(),
      capabilities: capabilities('openclaw'),
      connectionState: 'ready' as const,
      isPro: false,
      now: NOW,
      summary: {
        modelCount: 16,
        installedSkillCount: 105,
        cronJobCount: 6,
        cronFailureCount: 2,
        hasCronFailure: true,
        fileCount: 7,
        todayCostUsd: 1.2,
        todayTokens: 965_200,
        lastHeartbeatAt: NOW - 19 * 60_000 - 10_000,
        toolCount: 63,
        pendingConnectionCount: 1,
      },
    };
    const model = buildAgentSettingsModel(input);

    // The Gateway heartbeat is one shared value; with several Agents it cannot be attributed.
    expect(buildAgentSettingsModel({ ...input, agentCount: 2 }).identity.activeMinutesAgo).toBeNull();
    expect(buildAgentSettingsModel({ ...input, agentCount: 1 }).identity.activeMinutesAgo).toBe(19);
    // The backend is the avatar's corner mark; no `connection · backend` text line is composed.
    expect(model.identity).toEqual({
      name: 'Lucy',
      detail: undefined,
      backend: 'openclaw',
      backendLabel: 'OpenClaw',
      activeMinutesAgo: 19,
      editable: true,
      locked: false,
    });
    expect(model.stats.map((stat) => [stat.id, stat.placement])).toEqual([
      ['cron', 'hero'],
      ['usage', 'hero'],
      ['models', 'tile'],
      ['skills', 'tile'],
      ['files', 'tile'],
    ]);
    expect(model.stats).toEqual([
      expect.objectContaining({
        id: 'cron',
        title: 'Cron jobs',
        value: '6',
        detail: { key: '{{count}} failed', params: { count: 2 }, tone: 'bad' },
        attention: true,
        locked: false,
      }),
      expect.objectContaining({
        id: 'usage',
        title: 'Cost today',
        value: '$1.20',
        detail: undefined,
        attention: false,
      }),
      expect.objectContaining({ id: 'models', title: 'Models', value: '16', detail: undefined }),
      expect.objectContaining({ id: 'skills', title: 'Skills', value: '105' }),
      expect.objectContaining({ id: 'files', title: 'Memory', value: '7' }),
    ]);
    expect(model.groups).toHaveLength(1);
    // The connection group carries no heading; the connection label already names the roster group.
    expect(model.groups[0]).not.toHaveProperty('title');
    // Connection closes the list (owner request 2026-09-19).
    expect(model.groups[0]?.rows.map((row) => [row.id, row.placement])).toEqual([
      ['openclaw', 'advanced'],
      ['tools', 'advanced'],
      ['channels-devices', 'advanced'],
      ['logs', 'advanced'],
      ['connection', 'primary'],
    ]);
    expect(model.groups[0]?.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'connection', value: 'Online', attention: false }),
      expect.objectContaining({ id: 'tools', value: '63' }),
      expect.objectContaining({ id: 'channels-devices', value: '1', attention: true }),
      expect.objectContaining({ id: 'openclaw', locked: false }),
      expect.objectContaining({ id: 'logs', title: 'OpenClaw logs', locked: false }),
    ]));
  });

  it('degrades the cost card to tokens and drops captions when a number is missing', () => {
    const build = (summary: Parameters<typeof buildAgentSettingsModel>[0]['summary']) => buildAgentSettingsModel({
      connection: connection(),
      agent: agent(),
      capabilities: capabilities('openclaw'),
      connectionState: 'ready',
      isPro: true,
      now: NOW,
      summary,
    });

    const tokensOnly = build({ todayTokens: 12_000, cronJobCount: 3, cronFailureCount: 0 });
    expect(tokensOnly.stats.find((stat) => stat.id === 'usage')).toMatchObject({
      title: 'Tokens today',
      value: '12K',
      detail: undefined,
    });
    expect(tokensOnly.stats.find((stat) => stat.id === 'cron')).toMatchObject({
      value: '3',
      detail: undefined,
      attention: false,
    });
    expect(tokensOnly.identity.activeMinutesAgo).toBeNull();


    const nothing = build({});
    expect(nothing.stats.find((stat) => stat.id === 'usage')).toMatchObject({
      title: 'Cost today',
      value: undefined,
      detail: undefined,
    });
    expect(nothing.stats.every((stat) => stat.value === undefined)).toBe(true);
  });

  it('hides every false capability without branching on backend identity', () => {
    const hermes = buildAgentSettingsModel({
      connection: connection('hermes'),
      agent: agent('hermes'),
      capabilities: capabilities('hermes'),
      connectionState: 'ready',
      isPro: true,
      now: NOW,
      summary: { lastHeartbeatAt: NOW - 60_000 },
    });
    expect(hermes.stats.map((stat) => stat.id)).toEqual(['cron', 'usage', 'models', 'skills', 'files']);
    expect(hermes.groups.flatMap((group) => group.rows).map((row) => row.id)).toEqual(['connection']);
    // Hermes cannot edit or create Agents, so the identity row never renders; its files live on the Files page.
    expect(hermes.identity.editable).toBe(false);
    // Hermes declares no heartbeat, so a stray timestamp never becomes an activity line.
    expect(hermes.identity.activeMinutesAgo).toBeNull();

    const chatOnly = buildAgentSettingsModel({
      connection: connection('local-model'),
      agent: agent('local-model'),
      capabilities: capabilities('local-model', { attachments: false, models: false }),
      connectionState: 'ready',
      isPro: true,
    });
    expect(chatOnly.identity).toMatchObject({
      backend: 'local-model',
      editable: false,
    });
    expect(chatOnly.stats).toEqual([]);
    expect(chatOnly.groups.map((group) => group.rows.map((row) => row.id))).toEqual([['connection']]);
  });

  it('shows the combined channels row when any contributing capability is true', () => {
    const base = capabilities('local-model', { attachments: false, models: false, devices: true });
    const model = buildAgentSettingsModel({
      connection: connection('local-model'),
      agent: agent('local-model'),
      capabilities: base,
      connectionState: 'offline',
      isPro: true,
    });
    expect(model.groups[0]?.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'connection', value: 'Offline', attention: true }),
      expect.objectContaining({ id: 'channels-devices' }),
    ]));
  });

  it('locks the entire model for a permission-gated Agent', () => {
    const model = buildAgentSettingsModel({
      connection: connection(),
      agent: agent(),
      capabilities: capabilities('openclaw'),
      connectionState: 'ready',
      isPro: true,
      permissionDenied: true,
    });
    expect(model.identity).toMatchObject({ editable: false, locked: true });
    expect(model.groups.flatMap((group) => group.rows).every((row) => row.locked)).toBe(true);
    expect(model.stats.every((stat) => stat.locked)).toBe(true);
  });

  it.each([
    [{ initialized: false, hasAgent: false, connectionState: 'idle' }, 'loading'],
    [{ initialized: true, hasAgent: false, connectionState: 'ready' }, 'empty'],
    [{ initialized: true, hasAgent: true, connectionState: 'ready', permissionDenied: true }, 'permission'],
    [{ initialized: true, hasAgent: true, connectionState: 'error' }, 'error'],
    [{ initialized: true, hasAgent: true, connectionState: 'ready', hasError: true }, 'error'],
    [{ initialized: true, hasAgent: true, connectionState: 'reconnecting' }, 'offline'],
    [{ initialized: true, hasAgent: true, connectionState: 'ready' }, 'ready'],
  ] as const)('resolves page state precedence', (input, expected) => {
    expect(resolveAgentSettingsPageState(input)).toBe(expected);
  });

  it('formats compact tail values without leaking invalid numbers', () => {
    expect(formatCount(3.9)).toBe('3');
    expect(formatCount(-4)).toBe('0');
    expect(formatCount(Number.NaN)).toBeUndefined();
    expect(formatUsd(1.2)).toBe('$1.20');
    expect(formatUsd(12.49)).toBe('$12.49');
    expect(formatUsd(Number.POSITIVE_INFINITY)).toBeUndefined();
    expect(formatTokens(965_200)).toBe('965.2K');
    expect(formatTokens(1_000_000)).toBe('1M');
    expect(formatTokens(-5)).toBe('0');
    expect(formatTokens(Number.NaN)).toBeUndefined();
  });
});

 it.each(['openclaw', 'hermes'] as const)('labels a partial %s profile cost without changing its subtotal', (backend) => {
  const model = buildAgentSettingsModel({ connection: connection(backend), agent: agent(backend), capabilities: capabilities(backend), connectionState: 'ready', isPro: true, summary: { todayCostUsd: 0.258672624, todayCostMode: 'mixed' } });
  expect(model.stats.find((s) => s.id === 'usage')).toMatchObject({ value: '$0.26', title: 'Cost today', detail: { key: 'Partial', tone: 'neutral' } });
});


it('labels the Codex instruction entry Memory and preserves its files destination', () => {
  const model = buildAgentSettingsModel({ connection: connection('codex'), agent: agent('codex'), capabilities: capabilities('codex', { profileManagement: true }), connectionState: 'ready', isPro: false, summary: { fileCount: 1 } });
  expect(model.stats.find(row => row.id === 'files')).toEqual(expect.objectContaining({ title: 'Memory', section: 'files', value: '1' }));
});

it('gives DeepSeek Harness the same profile entries as Codex through profileManagement', () => {
  const input = { agent: agent('deepseek-harness'), connectionState: 'ready' as const, isPro: false, summary: { fileCount: 1, installedSkillCount: 2 } };
  const deepseek = buildAgentSettingsModel({ ...input, connection: connection('deepseek-harness'), capabilities: capabilities('deepseek-harness') });
  const codex = buildAgentSettingsModel({ ...input, connection: connection('codex'), agent: agent('codex'), capabilities: capabilities('codex', { profileManagement: true }) });
  expect(deepseek.stats.find(row => row.id === 'files')).toEqual(expect.objectContaining({ title: 'Memory', section: 'files', value: '1' }));
  expect(deepseek.stats.find(row => row.id === 'skills')).toEqual(expect.objectContaining({ value: '2' }));
  const profileRows = (model: typeof deepseek) => model.groups.flatMap(group => group.rows).map(row => [row.id, row.title]);
  expect(profileRows(deepseek)).toEqual(expect.arrayContaining([['plugins', 'Plugins'], ['tools', 'MCP']]));
  expect(deepseek.identity.backendLabel).toBe('DeepSeek Harness');
  expect(profileRows(deepseek).filter(([id]) => id === 'plugins' || id === 'tools')).toEqual(profileRows(codex).filter(([id]) => id === 'plugins' || id === 'tools'));
});
