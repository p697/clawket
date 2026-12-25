import { usageTimeZone } from '../../services/usage-time-zone';
import type { ConnectionRecord, SessionUpdate } from '@clawket/agent-protocol';
import openClawFixture from '../../../../../tests/compat/fixtures/v1/bridge/openclaw-forwarding-v1.json';
import hermesAttachmentFixture from '../../../../../tests/fixtures/hermes/m3-attachment-abort-v2.json';
import hermesSessionsFixture from '../../../../../tests/fixtures/hermes/m3-multi-session-v2.json';
import type { GatewayClient } from '../protocol';
import type { ConnectionState, GatewayConfig } from '../../types';
import {
  HermesAdapter,
  HERMES_MULTI_SESSION_CAPABILITY,
  legacyHermesMainSession,
  mapHermesSession,
} from './hermes';
import { OpenClawActivityClock, resolveOpenClawActivityAt } from './gateway-activity';
import { SessionCatalogSupersededError } from './session-catalog';
import {
  mapOpenClawSession,
  OPENCLAW_BRIDGE_CAPABILITY,
  OpenClawAdapter,
  readOpenClawSessionThinking,
} from './openclaw';
import { readConnectionRuntimeMetadata } from '../runtime-details';

type GatewayEventName =
  | 'connection'
  | 'health'
  | 'seqGap'
  | 'chatRunStart'
  | 'chatDelta'
  | 'chatCommentary'
  | 'chatTool'
  | 'chatFinal'
  | 'chatAborted'
  | 'chatError'
  | 'chatCompaction'
  | 'execApprovalRequested'
  | 'execApprovalResolved'
  | 'pairApprovalRequested'
  | 'pairApprovalResolved'
  | 'pairingRequired'
  | 'pairingResolved'
  | 'error';

class RecordedGateway {
  public config: GatewayConfig | null = null;
  public state: ConnectionState = 'idle';
  public connectCalls = 0;
  public disconnectCalls = 0;
  public currentConnectMeta: { capabilities: string[] } | undefined;
  public readonly connectMetas: Array<{ capabilities: string[] } | undefined> = [];
  public connectResponseCapabilities: readonly string[] | undefined;
  public connectResponseBridgeVersion: string | undefined;
  public gatewayVersion = '';
  public readonly requests: Array<{ method: string; params: object }> = [];
  public readonly aborts: Array<{ key: string; runId?: string }> = [];
  public sessions: Array<Record<string, unknown>> = [];
  public onConnect: ((attempt: number) => void) | undefined;
  public requestHandler: ((method: string, params: object) => unknown | Promise<unknown>) | undefined;

  private readonly listeners = new Map<string, Set<(payload: any) => void>>();

  public configure(config: GatewayConfig | null): void {
    this.config = config;
  }

  public on(event: GatewayEventName, listener: (payload: any) => void): () => void {
    const listeners = this.listeners.get(event) ?? new Set();
    listeners.add(listener);
    this.listeners.set(event, listeners);
    return () => listeners.delete(listener);
  }

  public emit(event: GatewayEventName, payload: any): void {
    if (event === 'connection') this.state = payload.state;
    for (const listener of this.listeners.get(event) ?? []) listener(payload);
  }

  public connect(): void {
    this.connectCalls += 1;
    this.connectMetas.push(this.currentConnectMeta
      ? { capabilities: [...this.currentConnectMeta.capabilities] }
      : undefined);
    this.onConnect?.(this.connectCalls);
  }

  public disconnect(): void {
    this.disconnectCalls += 1;
    this.emit('connection', { state: 'closed' });
  }

  public setConnectRequestMeta(meta?: { capabilities: string[] }): void {
    this.currentConnectMeta = meta;
  }

  public getConnectResponseCapabilities(): readonly string[] | undefined {
    return this.connectResponseCapabilities;
  }

  public getConnectResponseBridgeVersion(): string | undefined {
    return this.connectResponseBridgeVersion;
  }

  public getGatewayInfo(): { version: string } | null {
    return this.gatewayVersion ? { version: this.gatewayVersion } : null;
  }

  public getConnectionState(): ConnectionState {
    return this.state;
  }

  public async probeConnection(): Promise<boolean> {
    return this.state === 'ready';
  }

  public async request<T>(method: string, params: object = {}): Promise<T> {
    this.requests.push({ method, params });
    return await this.requestHandler?.(method, params) as T;
  }

  public async abortChat(key: string, runId?: string): Promise<void> {
    this.aborts.push({ key, runId });
  }

  public async listSessions(): Promise<any[]> {
    return this.sessions;
  }

  public async listAgents(): Promise<any> {
    return {
      defaultId: 'main',
      mainKey: 'main',
      agents: [{ id: 'main', name: 'Main Agent', identity: { emoji: 'M' } }],
    };
  }

  public async fetchIdentity(): Promise<any> {
    return { name: 'Recorded Main', emoji: 'R' };
  }

  public async patchSession(key: string, patch: object): Promise<any> {
    this.requests.push({ method: 'sessions.patch', params: { key, ...patch } });
    return { ok: true, key };
  }

  public async resetSession(key: string): Promise<any> {
    this.requests.push({ method: 'sessions.reset', params: { key } });
    return { ok: true, key };
  }

  public async deleteSession(key: string): Promise<any> {
    this.requests.push({ method: 'sessions.delete', params: { key } });
    return { ok: true, key };
  }
}

function gateway(value: RecordedGateway): GatewayClient {
  return value as unknown as GatewayClient;
}

function connection(
  backendKind: 'openclaw' | 'hermes',
  id = `${backendKind}-recorded`,
): ConnectionRecord {
  return {
    id,
    backendKind,
    transportKind: backendKind === 'openclaw' ? 'relay' : 'local',
    label: backendKind === 'openclaw' ? 'Recorded OpenClaw' : 'Recorded Hermes',
    createdAt: 1_700_000_000_000,
    url: backendKind === 'openclaw'
      ? 'wss://relay.fixture.invalid/ws'
      : 'ws://127.0.0.1:8787/v1/hermes/ws',
  };
}

function packet(label: string): any {
  return hermesSessionsFixture.packets.find((entry) => entry.label === label);
}

describe('OpenClawAdapter recorded v1 boundary', () => {
  it.each([undefined, 'off', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const)(
    'preserves the distinction between inherited and explicit thinking (%s)', async thinkingLevel => {
      const fake = new RecordedGateway();
      const adapter = new OpenClawAdapter(connection('openclaw'), { gateway: gateway(fake), historyCache: null });
      await adapter.prompt('agent:main:main', { text: 'hello', idempotencyKey: 'thinking-test', thinkingLevel });
      const params = fake.requests.at(-1)!.params;
      expect(params).toEqual({
        sessionKey: 'agent:main:main', message: 'hello', deliver: false, idempotencyKey: 'thinking-test',
        ...(thinkingLevel !== undefined ? { thinking: thinkingLevel } : {}),
      });
      expect(Object.prototype.hasOwnProperty.call(params, 'thinking')).toBe(thinkingLevel !== undefined);
    },
  );

  it.each(['/think high', 'describe this image'])('does not override inherited thinking for %s', async text => {
    const fake = new RecordedGateway();
    const adapter = new OpenClawAdapter(connection('openclaw'), { gateway: gateway(fake), historyCache: null });
    const attachments = text.startsWith('/think') ? undefined : [{ type: 'image' as const, mimeType: 'image/png', content: 'cG5n' }];
    await adapter.prompt('agent:main:main', { text, idempotencyKey: 'inherited-test', attachments });
    expect(fake.requests).toEqual([{ method: 'chat.send', params: {
      sessionKey: 'agent:main:main', message: text, deliver: false, idempotencyKey: 'inherited-test',
      ...(attachments ? { attachments } : {}),
    } }]);
  });

  it('discovers eight routes before the slowest identity and shares their enrichment with the chat', async () => {
    const fake = new RecordedGateway();
    const agents = Array.from({ length: 8 }, (_, id) => ({
      id: String(id), name: 'Agent', identity: { name: 'Name ' + id, emoji: '🌿' },
    }));
    let finish!: () => void;
    const slow = new Promise<void>(resolve => { finish = resolve; });
    const fetchIdentity = jest.fn(async (id: string) => {
      if (id === '7') await slow;
      return { name: 'From gateway ' + id, emoji: '🍵', avatar: '/avatars/' + id };
    });
    Object.assign(fake, { fetchIdentity, getBaseUrl: () => 'https://host.invalid' });
    fake.listAgents = async () => ({ defaultId: '7', mainKey: 'daily', agents });
    const adapter = new OpenClawAdapter(connection('openclaw'), { gateway: gateway(fake), historyCache: null });
    const initial = await adapter.listRosterAgents();
    expect(initial.agents).toHaveLength(8);
    expect(initial.agents[7]).toMatchObject({ name: 'Name 7', emoji: '🌿', mainSessionKey: 'agent:7:daily', isMain: true });
    const chat = adapter.listAgents();
    const another = await adapter.listRosterAgents();
    expect(fetchIdentity).toHaveBeenCalledTimes(8);
    finish();
    const resolved = await chat;
    expect(resolved[7]).toMatchObject({ name: 'From gateway 7', emoji: '🍵', avatarUrl: 'https://host.invalid/avatars/7' });
    expect(await initial.identities).toEqual(resolved);
    expect(await another.identities).toEqual(resolved);
    expect((await adapter.listRosterAgents()).agents).toEqual(resolved);
    expect(fetchIdentity).toHaveBeenCalledTimes(8);
    expect(initial.agents[7].name).toBe('Name 7');
  });

  it('retains successful identities briefly, retries missing data, and observes explicit reads and edits', async () => {
    const fake = new RecordedGateway();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(1000);
    const fetch = jest.spyOn(fake, 'fetchIdentity')
      .mockRejectedValueOnce(new Error('temporary'))
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ name: 'One' })
      .mockResolvedValueOnce({ name: 'Two' })
      .mockResolvedValueOnce({ name: 'Three' })
      .mockResolvedValueOnce({ name: 'Four' });
    Object.assign(fake, { updateAgent: async () => ({ ok: true, agentId: 'main' }) });
    const adapter = new OpenClawAdapter(connection('openclaw'), { gateway: gateway(fake), historyCache: null });
    try {
      const display = async () => (await adapter.listAgents())[0].name;
      expect(await display()).toBe('Main Agent');
      expect(await display()).toBe('Main Agent');
      expect(await display()).toBe('One');
      clock.mockReturnValue(31_000);
      expect(await display()).toBe('One');
      expect(fetch).toHaveBeenCalledTimes(3);
      clock.mockReturnValue(61_000);
      expect(await display()).toBe('Two');
      const manual = await adapter.listRosterAgents(true);
      expect(manual.agents[0].name).toBe('Two');
      expect((await manual.identities)?.[0].name).toBe('Three');
      await adapter.management.agents?.update?.('main', { name: 'Four' });
      expect(await display()).toBe('Four');
      expect(fetch).toHaveBeenCalledTimes(6);
    } finally { clock.mockRestore(); }
  });

  it('keeps a manual refresh even if a previous lookup finishes later on the same socket', async () => {
    const fake = new RecordedGateway();
    let finish!: (value: { name: string }) => void;
    const previous = new Promise<{ name: string }>(resolve => { finish = resolve; });
    const fetch = jest.spyOn(fake, 'fetchIdentity').mockReturnValueOnce(previous).mockResolvedValueOnce({ name: 'Updated' });
    const adapter = new OpenClawAdapter(connection('openclaw'), { gateway: gateway(fake), historyCache: null });
    const first = await adapter.listRosterAgents();
    const manual = await adapter.listRosterAgents(true);
    expect((await manual.identities)?.[0].name).toBe('Updated');
    finish({ name: 'Earlier' });
    expect(await first.identities).toEqual([]);
    expect((await adapter.listAgents())[0].name).toBe('Updated');
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each(['pull', 'disconnect'] as const)('keeps a non-main default scoped to the chat socket during a %s', async action => {
    const fake = new RecordedGateway();
    let mainKey = 'morning';
    const list = jest.spyOn(fake, 'listAgents').mockImplementation(async () => ({
      defaultId: 'north', mainKey, agents: [{ id: 'north', name: 'From list' }],
    }));
    let start!: () => void;
    let finish!: (result: { name: string }) => void;
    const started = new Promise<void>(resolve => { start = resolve; });
    const slow = new Promise<{ name: string }>(resolve => { finish = resolve; });
    const details = jest.spyOn(fake, 'fetchIdentity')
      .mockImplementationOnce(() => { start(); return slow; })
      .mockResolvedValueOnce({ name: 'Updated' });
    const adapter = new OpenClawAdapter(connection('openclaw'), { gateway: gateway(fake), historyCache: null });
    const chat = adapter.listAgents();
    await started;
    mainKey = 'evening';
    if (action === 'disconnect') adapter.disconnect();
    const refresh = await adapter.listRosterAgents(true);
    const current = await refresh.identities;
    expect(current?.[0]).toMatchObject({
      agentId: 'north', isMain: true, name: 'Updated', mainSessionKey: 'agent:north:evening',
    });
    finish({ name: 'Outdated' });
    expect(await chat).toEqual(action === 'pull' ? current : []);
    expect(list).toHaveBeenCalledTimes(2);
    expect(details).toHaveBeenCalledTimes(2);
  });

  it('takes a polled default and main key without waiting for a later optional retry', async () => {
    const fake = new RecordedGateway();
    const agents = [{ id: 'north', name: 'North' }, { id: 'south', name: 'South' }];
    const list = jest.spyOn(fake, 'listAgents')
      .mockResolvedValueOnce({ agents, defaultId: 'north', mainKey: 'morning' })
      .mockResolvedValueOnce({ agents, defaultId: 'south', mainKey: 'agent:south:evening' });
    let finish!: (result: { name: string }) => void;
    let retry!: (result: { name: string }) => void;
    const details = jest.spyOn(fake, 'fetchIdentity')
      .mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce({})
      .mockReturnValueOnce(new Promise(resolve => { retry = resolve; }));
    const adapter = new OpenClawAdapter(connection('openclaw'), { gateway: gateway(fake), historyCache: null });
    const chat = adapter.listAgents();
    await new Promise<void>(resolve => setImmediate(resolve)); // South has no profile yet.
    const poll = await adapter.listRosterAgents();
    finish({ name: 'North detail' });
    expect(await chat).toMatchObject([
      { agentId: 'north', name: 'North detail', isMain: false, mainSessionKey: 'agent:north:main' },
      { agentId: 'south', name: 'South', isMain: true, mainSessionKey: 'agent:south:evening' },
    ]);
    retry({ name: 'South detail' });
    expect((await poll.identities)?.[1].name).toBe('South detail');
    expect(list).toHaveBeenCalledTimes(2);
    expect(details).toHaveBeenCalledTimes(3);
  });

  it('shares an in-flight list only until the owning socket retires', async () => {
    const fake = new RecordedGateway();
    let finish!: () => void;
    const late = new Promise<void>(resolve => { finish = resolve; });
    const list = jest.spyOn(fake, 'listAgents').mockReturnValueOnce(late);
    const details = jest.spyOn(fake, 'fetchIdentity');
    const adapter = new OpenClawAdapter(connection('openclaw'), { gateway: gateway(fake), historyCache: null });
    const previous = [adapter.listRosterAgents(), adapter.listAgents()];
    expect(list).toHaveBeenCalledTimes(1);
    adapter.disconnect();
    expect((await adapter.listAgents())[0].name).toBe('Recorded Main');
    finish();
    await Promise.all(previous.map(read => expect(read).rejects.toBeInstanceOf(SessionCatalogSupersededError)));
    expect(list).toHaveBeenCalledTimes(2);
    expect(details).toHaveBeenCalledTimes(1);
  });

  it('discards removed Agents, changed hints and late answers from an old connection', async () => {
    const fake = new RecordedGateway();
    let secondary = true;
    let name = 'First';
    fake.listAgents = async () => ({
      defaultId: 'main', mainKey: 'main',
      agents: [{ id: 'main', name }, ...(secondary ? [{ id: 'side' }] : [])],
    });
    let finish!: (value: { name: string }) => void;
    const late = new Promise<{ name: string }>(resolve => { finish = resolve; });
    const fetch = jest.spyOn(fake, 'fetchIdentity').mockReturnValueOnce(late);
    const adapter = new OpenClawAdapter(connection('openclaw'), { gateway: gateway(fake), historyCache: null });
    const old = await adapter.listRosterAgents();
    adapter.disconnect();
    secondary = false;
    await adapter.listAgents();
    finish({ name: 'Old socket' });
    expect(await old.identities).toEqual([]);
    expect((await adapter.listAgents())[0].name).toBe('Recorded Main');
    expect(fetch).toHaveBeenCalledTimes(3);
    secondary = true;
    await adapter.listAgents();
    expect(fetch).toHaveBeenCalledTimes(4);
    secondary = false;
    await adapter.listAgents();
    name = 'Second';
    secondary = true;
    await adapter.listAgents();
    expect(fetch).toHaveBeenCalledTimes(6);
  });

  it('falls back on a missing profile and accepts its retry while a different Agent is still loading', async () => {
    const fake = new RecordedGateway();
    fake.listAgents = async () => ({
      defaultId: 'main', mainKey: 'main', agents: [{ id: 'main', name: 'From list' }, { id: 'side' }],
    });
    let finish!: (value: { name: string }) => void;
    const late = new Promise<{ name: string }>(resolve => { finish = resolve; });
    const fetch = jest.spyOn(fake, 'fetchIdentity')
      .mockResolvedValueOnce({ name: 'Old name' }).mockResolvedValueOnce({ name: 'Old side' })
      .mockResolvedValueOnce({ name: ' ', emoji: false }).mockReturnValueOnce(late)
      .mockResolvedValueOnce({ name: 'New name' });
    const adapter = new OpenClawAdapter(connection('openclaw'), { gateway: gateway(fake), historyCache: null });
    await adapter.listAgents();
    const refreshing = await adapter.listRosterAgents(true);
    expect(refreshing.agents[0].name).toBe('Old name');
    const retry = await adapter.listRosterAgents();
    expect(retry.agents[0].name).toBe('From list');
    finish({ name: 'New side' });
    expect((await refreshing.identities)?.map(row => row.name)).toEqual(['New name', 'New side']);
    expect(await retry.identities).toEqual(await refreshing.identities);
    expect(fetch).toHaveBeenCalledTimes(5);
  });

  it.each(['main', 'daily'])('scopes the gateway main alias %s to each agent', async (alias) => {
    const fake = new RecordedGateway();
    fake.listAgents = async () => ({
      defaultId: 'lucy', mainKey: alias,
      agents: [{ id: 'lucy' }, { id: 'operator' }],
    });
    const adapter = new OpenClawAdapter(connection('openclaw'), { gateway: gateway(fake) });
    const agents = await adapter.listAgents();
    expect(agents.map((agent) => agent.mainSessionKey)).toEqual([
      `agent:lucy:${alias}`, `agent:operator:${alias}`,
    ]);
  });

  it('reads and writes OpenClaw selection through its supported session and config APIs', async () => {
    const fake = new RecordedGateway();
    fake.sessions = [{ key: 'agent:main:main', model: 'gpt-5.6-sol', modelProvider: 'openai' }];
    const catalog = [{ id: 'gpt-5.6-sol', name: 'GPT', provider: 'openai' }];
    const listModels = jest.fn(async () => catalog);
    const getConfig = jest.fn(async () => ({ hash: 'version-1', config: { agents: { defaults: { model: { primary: 'openai/gpt-5.6-sol' } } } } }));
    const patchConfig = jest.fn(async () => ({ ok: true }));
    Object.assign(fake, { listModels, getConfig, patchConfig });
    const adapter = new OpenClawAdapter(connection('openclaw'), { gateway: gateway(fake) });
    await expect(adapter.management.models!.getSelection!('agent:main:main')).resolves.toMatchObject({
      currentModel: 'gpt-5.6-sol', currentProvider: 'openai', models: catalog,
    });
    await expect(adapter.management.models!.setSelection!({ scope: 'session', sessionKey: 'agent:main:main', model: 'next', provider: 'openai' }))
      .resolves.toMatchObject({ scope: 'session', currentModel: 'next' });
    expect(fake.requests).toEqual([{ method: 'sessions.patch', params: { key: 'agent:main:main', model: 'openai/next' } }]);
    await expect(adapter.management.models!.getSelection!()).resolves.toMatchObject({ currentModel: 'gpt-5.6-sol' });
    await adapter.management.models!.setSelection!({ scope: 'global', model: 'next', provider: 'openai' });
    expect(patchConfig).toHaveBeenCalledWith(JSON.stringify({ agents: { defaults: { model: { primary: 'openai/next' } } } }), 'version-1');
    expect(fake.requests.some(({ method }) => method === 'model.get' || method === 'model.set')).toBe(false);
  });

  it('reads the thinking levels a 2026.x Gateway reports per session and writes them with sessions.patch', async () => {
    const fake = new RecordedGateway();
    const levels = (...ids: string[]) => ids.map((id) => ({ id, label: id }));
    fake.sessions = [{
      key: 'agent:main:main', model: 'gpt-6-astra', modelProvider: 'openai',
      // The stored level stays as written; the Gateway reports the one in effect for this model.
      thinkingLevel: 'adaptive', effectiveThinkingLevel: 'medium', thinkingDefault: 'medium',
      thinkingLevels: levels('off', 'low', 'medium', 'high', 'xhigh', 'max'),
      thinkingOptions: ['off', 'low', 'medium', 'high', 'xhigh', 'max'],
    }];
    Object.assign(fake, { listModels: jest.fn(async () => [{ id: 'gpt-6-astra', name: 'GPT-6-Astra', provider: 'openai' }]) });
    const adapter = new OpenClawAdapter(connection('openclaw'), { gateway: gateway(fake) });
    // Until the Gateway has reported levels, choices keep the `/think` command path.
    expect(adapter.management.models!.setThinkingLevel).toBeUndefined();
    await expect(adapter.management.models!.getSelection!('agent:main:main')).resolves.toMatchObject({
      currentModel: 'gpt-6-astra', thinkingLevel: 'medium', thinkingLevels: ['off', 'low', 'medium', 'high', 'xhigh', 'max'],
    });

    fake.requestHandler = async (method) => (method === 'sessions.patch' ? {
      ok: true,
      key: 'agent:main:main',
      resolved: {
        modelProvider: 'anthropic', model: 'claude-fable-5', thinkingLevel: 'high',
        // OpenClaw lists adaptive between medium and high; the sheet keeps it last and drops unknown ids.
        thinkingLevels: levels('minimal', 'low', 'medium', 'adaptive', 'high', 'xhigh', 'max', 'turbo'),
      },
    } : undefined);
    await expect(adapter.management.models!.setSelection!({
      scope: 'session', sessionKey: 'agent:main:main', model: 'claude-fable-5', provider: 'anthropic',
    })).resolves.toMatchObject({
      currentModel: 'claude-fable-5', thinkingLevel: 'high',
      thinkingLevels: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'adaptive'],
    });
    await expect(adapter.management.models!.setThinkingLevel!('agent:main:main', 'high')).resolves.toMatchObject({
      currentModel: 'claude-fable-5', currentProvider: 'anthropic', thinkingLevel: 'high',
    });
    expect(fake.requests.at(-1)).toEqual({ method: 'sessions.patch', params: { key: 'agent:main:main', thinkingLevel: 'high' } });

    // A result shape without the resolved model reads the session back instead of clearing it.
    fake.requestHandler = async () => ({ ok: true, key: 'agent:main:main' });
    await expect(adapter.management.models!.setThinkingLevel!('agent:main:main', 'low')).resolves.toMatchObject({
      currentModel: 'gpt-6-astra', thinkingLevels: ['off', 'low', 'medium', 'high', 'xhigh', 'max'],
    });
  });

  it('keeps older Gateway sessions on the static levels and the /think command', async () => {
    const fake = new RecordedGateway();
    fake.onConnect = () => fake.emit('connection', { state: 'ready' });
    fake.sessions = [{ key: 'agent:main:main', model: 'gpt-5.6-sol', modelProvider: 'openai', thinkingLevel: 'high' }];
    Object.assign(fake, { listModels: jest.fn(async () => []) });
    const adapter = new OpenClawAdapter(connection('openclaw'), { gateway: gateway(fake) });
    const selection = await adapter.management.models!.getSelection!('agent:main:main');
    expect(selection).not.toHaveProperty('thinkingLevels');
    expect(selection).not.toHaveProperty('thinkingLevel');
    await adapter.listSessions();
    expect(adapter.management.models!.setThinkingLevel).toBeUndefined();
    expect(adapter.management.models!.listThinkingLevels!()).toEqual(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'adaptive']);

    fake.sessions = [{ ...fake.sessions[0], thinkingLevels: [{ id: 'low', label: 'low' }] }];
    await adapter.listSessions();
    expect(adapter.management.models!.setThinkingLevel).toEqual(expect.any(Function));
  });

  it('reads the reported OpenClaw thinking levels defensively', () => {
    expect(readOpenClawSessionThinking(null)).toEqual({});
    expect(readOpenClawSessionThinking({ thinkingLevels: 'high' })).toEqual({});
    expect(readOpenClawSessionThinking({ thinkingLevels: [{ id: 'turbo' }], thinkingLevel: 'high' })).toEqual({});
    // Older rows carry labels only.
    expect(readOpenClawSessionThinking({ thinkingOptions: ['High', 'low'], thinkingDefault: 'LOW' }))
      .toEqual({ thinkingLevels: ['low', 'high'], thinkingLevel: 'low' });
    expect(readOpenClawSessionThinking({ thinkingLevels: [{ id: 'medium' }], effectiveThinkingLevel: 'unknown' }))
      .toEqual({ thinkingLevels: ['medium'] });
  });

  it('reads and writes OpenClaw channel routing through versioned config', async () => {
    const fake = new RecordedGateway();
    const getConfig = jest.fn(async (): Promise<{ hash: string | null; config: Record<string, unknown> }> => ({
      hash: 'v1', config: { session: { dmScope: 'per-channel-peer' } },
    }));
    const patchConfig = jest.fn(async () => ({ ok: true }));
    Object.assign(fake, { getConfig, patchConfig });
    const adapter = new OpenClawAdapter(connection('openclaw'), { gateway: gateway(fake) });
    const channels = adapter.management.channels!;

    await expect(channels.getRouting!()).resolves.toEqual({ dmScope: 'per-channel-peer' });
    getConfig.mockResolvedValueOnce({ hash: 'v1', config: {} });
    await expect(channels.getRouting!()).resolves.toEqual({ dmScope: 'main' });

    await channels.setRouting!({ dmScope: 'main' });
    expect(patchConfig).toHaveBeenLastCalledWith(JSON.stringify({ session: { dmScope: 'main' } }), 'v1');
    await channels.setAccountEnabled!({ channelId: 'telegram', accountId: 'default', enabled: false });
    expect(patchConfig).toHaveBeenLastCalledWith(JSON.stringify({
      channels: { telegram: { accounts: { default: { enabled: false } } } },
    }), 'v1');
    expect(patchConfig).toHaveBeenCalledTimes(2);

    getConfig.mockResolvedValueOnce({ hash: null, config: {} });
    await expect(channels.setRouting!({ dmScope: 'per-peer' })).rejects.toMatchObject({ message: 'Gateway config hash is missing' });
    patchConfig.mockResolvedValueOnce({ ok: false });
    await expect(channels.setAccountEnabled!({ channelId: 'telegram', accountId: 'default', enabled: true }))
      .rejects.toMatchObject({ message: 'Gateway rejected the channel account change' });
    patchConfig.mockResolvedValueOnce({ ok: false });
    await expect(channels.setRouting!({ dmScope: 'per-peer' }))
      .rejects.toMatchObject({ message: 'Gateway rejected the direct message scope' });
  });

  it('manages the OpenClaw model catalog through versioned config reads and writes', async () => {
    const fake = new RecordedGateway();
    const config = {
      agents: { defaults: { model: { primary: 'openai/gpt' }, models: { 'openai/gpt': {} } } },
      models: { providers: { openai: { baseUrl: 'https://api.openai.com/v1', models: [{ id: 'gpt', name: 'GPT' }] } } },
    };
    const listModels = jest.fn(async () => [{ id: 'gpt', name: 'GPT', provider: 'openai' }, { id: 'sonnet', name: 'Sonnet', provider: 'anthropic' }]);
    const getConfig = jest.fn(async (): Promise<{ hash: string | null; config: Record<string, unknown> }> => ({ hash: 'v1', config }));
    const patchConfig = jest.fn(async () => ({ ok: true }));
    const setConfig = jest.fn(async () => ({ ok: true }));
    Object.assign(fake, { listModels, getConfig, patchConfig, setConfig });
    const adapter = new OpenClawAdapter(connection('openclaw'), { gateway: gateway(fake) });
    const models = adapter.management.models!;

    const catalog = await models.getCatalog!();
    expect(catalog.defaults.primary).toBe('openai/gpt');
    expect(catalog.allowlist).toEqual(['openai/gpt']);
    expect(catalog.providers.map((provider) => [provider.slug, provider.explicit, provider.models.length])).toEqual([
      ['anthropic', false, 1], ['openai', true, 1],
    ]);

    await models.saveCatalog!({ defaults: { primary: 'anthropic/sonnet', fallbacks: ['openai/gpt'], thinkingDefault: 'low' } });
    expect(patchConfig).toHaveBeenLastCalledWith(JSON.stringify({
      agents: { defaults: { model: { primary: 'anthropic/sonnet', fallbacks: ['openai/gpt'] }, thinkingDefault: 'low', models: { 'anthropic/sonnet': {} } } },
    }), 'v1');
    await models.saveCatalog!({});
    getConfig.mockResolvedValueOnce({ hash: 'v1', config: { ...config, agents: { defaults: { model: { primary: 'openai/gpt', fallbacks: ['anthropic/sonnet', 'openai/mini'] } } } } });
    await models.saveCatalog!({ defaults: { primary: 'openai/gpt', fallbacks: ['anthropic/sonnet'], thinkingDefault: '' } });
    expect(patchConfig).toHaveBeenLastCalledWith(
      JSON.stringify({ agents: { defaults: { model: { primary: 'openai/gpt', fallbacks: ['anthropic/sonnet'] } } } }),
      'v1',
      { replacePaths: ['agents.defaults.model.fallbacks'] },
    );
    expect(patchConfig).toHaveBeenCalledTimes(2);
    expect(patchConfig.mock.calls[0]).toHaveLength(2);

    await models.addModel!({ provider: 'openai', modelId: 'gpt-mini', modelName: '' });
    expect(patchConfig).toHaveBeenLastCalledWith(JSON.stringify({
      models: { providers: { openai: { models: [{ id: 'gpt-mini', name: 'gpt-mini' }] } } },
      agents: { defaults: { models: { 'openai/gpt-mini': {} } } },
    }), 'v1');
    await expect(models.addModel!({ provider: 'openai', modelId: 'gpt', modelName: 'GPT' })).rejects.toMatchObject({ message: 'This model is already configured' });

    await expect(models.inspectDeletion!({ provider: 'openai', modelId: 'gpt' })).resolves.toMatchObject({
      canDelete: false, blocks: [{ reason: 'defaults_primary' }],
    });
    await expect(models.deleteModel!({ provider: 'openai', modelId: 'gpt' })).rejects.toMatchObject({ message: 'This model is still referenced by Gateway config' });
    getConfig.mockResolvedValueOnce({ hash: 'v2', config: { ...config, agents: { defaults: { models: { 'openai/gpt': {} } } } } });
    await models.deleteModel!({ provider: 'openai', modelId: 'gpt' });
    expect(setConfig).toHaveBeenCalledWith(JSON.stringify({
      agents: { defaults: { models: {} } },
      models: { providers: { openai: { baseUrl: 'https://api.openai.com/v1', models: [] } } },
    }), 'v2');

    await models.setCost!({ provider: 'openai', modelId: 'gpt', modelName: 'GPT', cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } });
    expect(patchConfig).toHaveBeenLastCalledWith(JSON.stringify({
      models: { providers: { openai: { models: [{ id: 'gpt', cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } }] } } },
    }), 'v1');
    await expect(models.setCost!({ provider: 'anthropic', modelId: 'sonnet', modelName: 'Sonnet', cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } }))
      .rejects.toMatchObject({ message: 'Provider is not declared in Gateway config' });
    await expect(models.setCost!({ provider: 'openai', modelId: 'gpt', modelName: 'GPT', cost: { input: -1, output: 2, cacheRead: 0, cacheWrite: 0 } }))
      .rejects.toMatchObject({ message: 'Cost values must be non-negative numbers' });

    getConfig.mockResolvedValueOnce({ hash: null, config });
    await expect(models.saveCatalog!({ defaults: { primary: 'x/y', fallbacks: [], thinkingDefault: '' } })).rejects.toMatchObject({ message: 'Gateway config hash is missing' });
    patchConfig.mockResolvedValueOnce({ ok: false });
    await expect(models.saveCatalog!({ defaults: { primary: 'x/y', fallbacks: [], thinkingDefault: '' } })).rejects.toMatchObject({ message: 'Gateway rejected model settings' });
    expect(fake.requests).toEqual([]);
  });

  it('keeps channel deletion outside the App even when legacy metadata omits its policy', () => {
    const session = mapOpenClawSession('openclaw-recorded', {
      key: 'agent:main:channel:recorded',
      channel: 'recorded',
    });

    expect(session.kind).toBe('channel');
    expect(session.allowedActions).toEqual({
      rename: true,
      reset: true,
      delete: false,
      pin: true,
    });
  });

  it('separates human activity from heartbeat housekeeping on a current Gateway list', async () => {
    const fake = new RecordedGateway();
    fake.onConnect = () => fake.emit('connection', { state: 'ready' });
    fake.sessions = [
      // Heartbeat-only main chat: 40 polls moved updatedAt, nobody ever wrote to the user.
      { key: 'agent:main:main', title: 'Main', updatedAt: 900 },
      // User turn started at 300, run completed at 320.
      { key: 'agent:main:channel:general', title: '#general', channel: 'general', updatedAt: 950, lastInteractionAt: 300, lastActivityAt: 320 },
      // Cron output counts as activity even without an interaction.
      { key: 'agent:main:cron:daily', title: '[Cron] Daily', updatedAt: 960, lastActivityAt: 310 },
    ];
    const adapter = new OpenClawAdapter(connection('openclaw'), { gateway: gateway(fake) });
    await adapter.connect();

    const sessions = await adapter.listSessions('main');
    expect(sessions.map((entry) => [entry.key, entry.updatedAt, entry.lastActivityAt])).toEqual([
      ['agent:main:main', 900, null],
      ['agent:main:channel:general', 950, 320],
      ['agent:main:cron:daily', 960, 310],
    ]);
  });

  it('remembers modern activity times across sparse lists on this Gateway only', () => {
    const clock = new OpenClawActivityClock();
    const quiet = { updatedAt: 500 };
    expect(resolveOpenClawActivityAt(quiet, clock.observe([quiet]))).toBe(500);
    const current = clock.observe([quiet, { lastInteractionAt: 100 }]);
    expect(resolveOpenClawActivityAt(quiet, current)).toBeNull();
    expect(resolveOpenClawActivityAt(quiet, clock.observe([]))).toBeNull();
    expect(resolveOpenClawActivityAt(quiet, clock.observe([quiet]))).toBeNull();
    const another = new OpenClawActivityClock();
    expect(resolveOpenClawActivityAt(quiet, another.observe([quiet]))).toBe(500);
    expect(resolveOpenClawActivityAt(quiet, another.observe([{ lastActivityAt: 10 }]))).toBeNull();
  });

  it('uses the later user-facing timestamp even before an incoming message has a reply', () => {
    expect(resolveOpenClawActivityAt({ updatedAt: 500, lastInteractionAt: 200, lastActivityAt: 260 })).toBe(260);
    expect(resolveOpenClawActivityAt({ updatedAt: 500, lastInteractionAt: 270, lastActivityAt: 260 })).toBe(270);
    expect(resolveOpenClawActivityAt({ updatedAt: 500, lastInteractionAt: 200 })).toBe(200);
    expect(resolveOpenClawActivityAt({ updatedAt: 500 })).toBeNull();
    expect(resolveOpenClawActivityAt({ updatedAt: 500 }, { legacyActivity: true })).toBe(500);
    expect(resolveOpenClawActivityAt({ updatedAt: null }, { legacyActivity: true })).toBeNull();
    expect(mapOpenClawSession('c', { key: 'agent:main:main', updatedAt: 500, lastActivityAt: 90 }).lastActivityAt).toBe(90);
  });

  it('marks what an Agent handed out, and leaves its place in the released list as it was', () => {
    const map = (row: Partial<Parameters<typeof mapOpenClawSession>[1]> & { key: string }) => {
      const { kind, parentSessionKey, subAgent } = mapOpenClawSession('c', { updatedAt: 1, ...row });
      return { kind, parentSessionKey, subAgent };
    };
    const parentSessionKey = 'agent:main:main';
    expect(map({ key: 'agent:main:dashboard:new', kind: 'direct', parentSessionKey })).toEqual({ kind: 'direct', parentSessionKey, subAgent: undefined });
    expect(map({ key: 'agent:main:subagent:1', spawnedBy: parentSessionKey })).toEqual({ kind: 'subagent', parentSessionKey, subAgent: true });
    expect(map({ key: 'agent:codex:acp:1', kind: 'direct', spawnedBy: parentSessionKey })).toEqual({ kind: 'direct', parentSessionKey, subAgent: true });
    expect(mapHermesSession('c', { key: 'h1', kind: 'direct', channel: 'subagent', updatedAt: 1 })).toMatchObject({ kind: 'direct', subAgent: true });
    expect(mapHermesSession('c', { key: 'h2', kind: 'direct', channel: 'cli', updatedAt: 1 })).not.toHaveProperty('subAgent');
  });

  it('keeps the recorded v1 prompt body and maps agents, sessions, and events', async () => {
    const fake = new RecordedGateway();
    fake.onConnect = () => fake.emit('connection', { state: 'ready' });
    fake.sessions = [
      { key: 'agent:main:main', title: 'Main', updatedAt: 10 },
      { key: 'agent:main:subagent:child', title: 'Child', spawnedBy: 'agent:main:main', updatedAt: 9 },
      { key: 'agent:other:cron:daily', title: '[Cron] Daily', updatedAt: 8 },
    ];
    fake.requestHandler = (method) => method === 'chat.send' ? { runId: 'compat-run-1' } : {};
    const adapter = new OpenClawAdapter(connection('openclaw'), { gateway: gateway(fake) });

    await adapter.connect();
    expect(adapter.state).toBe('ready');
    expect(adapter.negotiatedBridgeCapabilityMode).toBe('legacy');

    const agents = await adapter.listAgents();
    expect(agents).toEqual([expect.objectContaining({
      agentId: 'main',
      name: 'Recorded Main',
      isMain: true,
      mainSessionKey: 'agent:main:main',
    })]);
    const sessions = await adapter.listSessions('main');
    expect(sessions.map((entry) => [entry.key, entry.kind])).toEqual([
      ['agent:main:main', 'main'],
      ['agent:main:subagent:child', 'subagent'],
    ]);
    expect(sessions[0].allowedActions.delete).toBe(false);
    expect(sessions[1].parentSessionKey).toBe('agent:main:main');
    // A v1 Gateway reports no user-facing timestamps: activity falls back to updatedAt.
    expect(sessions.map((entry) => entry.lastActivityAt)).toEqual([10, 9]);

    const recordedChat = openClawFixture.frames.find((frame) => frame.sequence === 20)?.payload as any;
    await expect(adapter.prompt('agent:main:main', {
      text: recordedChat.params.message,
      thinkingLevel: recordedChat.params.thinking,
      idempotencyKey: recordedChat.params.idempotencyKey,
    })).resolves.toEqual({ runId: 'compat-run-1' });
    expect(fake.requests.at(-1)).toEqual({
      method: 'chat.send',
      params: recordedChat.params,
    });

    const updates: SessionUpdate[] = [];
    adapter.on('update', (update) => updates.push(update));
    fake.emit('chatDelta', {
      runId: 'compat-run-1',
      sessionKey: 'agent:main:main',
      text: 'recorded delta',
    });
    fake.emit('chatCommentary', {
      runId: 'compat-run-1',
      sessionKey: 'agent:main:main',
      itemId: 'msg_1',
      text: 'Checking the folder.',
    });
    fake.emit('chatFinal', {
      runId: 'compat-run-1',
      sessionKey: 'agent:main:main',
      message: { role: 'assistant', content: 'recorded final' },
    });
    expect(updates).toEqual([
      expect.objectContaining({ type: 'agent_message_chunk', text: 'recorded delta' }),
      { type: 'agent_commentary_chunk', runId: 'compat-run-1', sessionKey: 'agent:main:main', itemId: 'msg_1', text: 'Checking the folder.' },
      expect.objectContaining({ type: 'run_finished', stopReason: 'end_turn' }),
    ]);
  });

  it.each(['unknown', 'v2', 'legacy'] as const)('performs one no-meta fallback from %s when the Bridge rejects capability metadata', async (mode) => {
    const fake = new RecordedGateway();
    fake.onConnect = (attempt) => {
      if (attempt === 1) {
        fake.emit('connection', { state: 'challenging' });
        queueMicrotask(() => fake.emit('error', {
          code: 'invalid_request',
          message: 'unknown property meta in closed schema',
        }));
        return;
      }
      queueMicrotask(() => fake.emit('connection', { state: 'ready' }));
    };
    const persisted: string[] = [];
    const adapter = new OpenClawAdapter(connection('openclaw', 'fallback'), {
      gateway: gateway(fake),
      bridgeCapabilityMode: mode,
      onBridgeCapabilityMode: (mode) => { persisted.push(mode); },
    });

    await adapter.connect();

    expect(fake.connectMetas).toEqual([
      { capabilities: [OPENCLAW_BRIDGE_CAPABILITY] },
      undefined,
    ]);
    expect(fake.connectCalls).toBe(2);
    expect(adapter.negotiatedBridgeCapabilityMode).toBe('legacy');
    expect(persisted).toEqual(mode === 'legacy' ? [] : ['legacy']);
  });

  it.each(['unknown', 'legacy'] as const)('learns upgraded Bridge capability from cached %s only on a matching success', async mode => {
    const fake = new RecordedGateway();
    fake.connectResponseCapabilities = [OPENCLAW_BRIDGE_CAPABILITY];
    fake.onConnect = () => fake.emit('connection', { state: 'ready' });
    const adapter = new OpenClawAdapter(connection('openclaw', 'v2'), {
      gateway: gateway(fake),
      bridgeCapabilityMode: mode,
    });

    await adapter.connect();

    expect(fake.connectMetas).toEqual([{ capabilities: [OPENCLAW_BRIDGE_CAPABILITY] }]);
    expect(adapter.negotiatedBridgeCapabilityMode).toBe('v2');
  });

  it('exposes sanitized Bridge handshake metadata to the connection layer', () => {
    const fake = new RecordedGateway();
    fake.gatewayVersion = 'openclaw-gateway-2026.9.5';
    fake.connectResponseBridgeVersion = ' 3.0.0 ';
    fake.connectResponseCapabilities = [OPENCLAW_BRIDGE_CAPABILITY];
    const adapter = new OpenClawAdapter(connection('openclaw', 'metadata'), {
      gateway: gateway(fake),
    });

    expect(readConnectionRuntimeMetadata(adapter)).toEqual({
      bridgeVersion: '3.0.0',
      bridgeCapabilities: [OPENCLAW_BRIDGE_CAPABILITY],
    });
  });

  it('offers phone-started Bridge update only from the Relay Bridge handshake', async () => {
    const status = { id: '5b0c7a0e-3c1f-4e8e-9b2a-6f1d2c3b4a59', state: 'checking', startedAt: 1 };
    const fake = new RecordedGateway() as RecordedGateway & { requestBridgeUpdate: jest.Mock; requestBridgeUpdateStatus: jest.Mock };
    fake.requestBridgeUpdate = jest.fn(async () => ({ accepted: true, status }));
    fake.requestBridgeUpdateStatus = jest.fn(async () => ({ status }));
    fake.connectResponseCapabilities = [OPENCLAW_BRIDGE_CAPABILITY, 'bridge.remote-update.v1'];
    fake.onConnect = () => fake.emit('connection', { state: 'ready' });
    const adapter = new OpenClawAdapter(connection('openclaw', 'remote-update'), { gateway: gateway(fake) });
    expect(adapter.bridgeUpdate).toBeUndefined();
    await adapter.connect();
    expect(adapter.capabilities.bridgeRemoteUpdate).toBe(true);
    await expect(adapter.bridgeUpdate!.start()).resolves.toEqual({ accepted: true, status });
    await expect(adapter.bridgeUpdate!.status()).resolves.toEqual(status);
    expect(fake.requestBridgeUpdate).toHaveBeenCalledWith();
    expect(fake.requests).toEqual([]);
    fake.connectResponseCapabilities = [OPENCLAW_BRIDGE_CAPABILITY];
    fake.emit('connection', { state: 'reconnecting' });
    fake.emit('connection', { state: 'ready' });
    expect(adapter.capabilities.bridgeRemoteUpdate).toBe(false);
    expect(adapter.bridgeUpdate).toBeUndefined();
  });

  it('never aliases an OpenClaw Gateway version to a missing Bridge version', () => {
    const fake = new RecordedGateway();
    fake.gatewayVersion = 'openclaw-gateway-2026.9.5';
    fake.connectResponseCapabilities = [OPENCLAW_BRIDGE_CAPABILITY];
    const adapter = new OpenClawAdapter(connection('openclaw', 'legacy-metadata'), {
      gateway: gateway(fake),
    });

    expect(readConnectionRuntimeMetadata(adapter)).toEqual({
      bridgeVersion: null,
      bridgeCapabilities: [OPENCLAW_BRIDGE_CAPABILITY],
    });
  });
});

describe('HermesAdapter recorded M3 boundary', () => {
  it('waits for recorded health and maps multi-session CRUD plus two history pages', async () => {
    const fake = new RecordedGateway();
    const created = {
      ...(packet('sessions.create').expect.payload.session as Record<string, unknown>),
      key: 'bridge-recorded-session',
      sessionId: 'backing-recorded-session',
      updatedAt: 1_700_000_003_000,
    };
    fake.onConnect = () => fake.emit('connection', { state: 'ready' });
    fake.requestHandler = (method, params) => {
      if (method === 'sessions.list') return packet('sessions.list.initial').expect.payload;
      if (method === 'sessions.create') return { session: created };
      if (method === 'chat.history') {
        const label = 'cursor' in params ? 'chat.history.page-2' : 'chat.history.page-1';
        const payload = structuredClone(packet(label).expect.payload);
        if (label === 'chat.history.page-1') payload.nextCursor = 'recorded-cursor';
        return payload;
      }
      return { ok: true };
    };
    const adapter = new HermesAdapter(connection('hermes'), { gateway: gateway(fake) });
    const connecting = adapter.connect();
    expect(adapter.state).toBe('handshaking');
    fake.emit('health', {
      ...hermesSessionsFixture.firstFrame.payload,
      bridgeVersion: ' 3.0.0-hermes ',
    });
    await connecting;

    expect(adapter.state).toBe('ready');
    expect(adapter.capabilities.sessions).toBe(true);
    expect(adapter.connection.bridgeOutdated).toBeUndefined();
    expect(readConnectionRuntimeMetadata(adapter)).toEqual({
      bridgeVersion: '3.0.0-hermes',
      bridgeCapabilities: [
        'bridge.capabilities.v2',
        'hermes.multi-session.v2',
      ],
    });
    const sessions = await adapter.listSessions();
    expect(sessions).toEqual([expect.objectContaining({
      key: 'native-recorded-session',
      source: 'native',
      title: 'Recorded native session',
      allowedActions: { rename: false, reset: false, delete: false, pin: true },
    })]);

    const first = await adapter.loadSession('native-recorded-session', { limit: 2 });
    const second = await adapter.loadSession('native-recorded-session', {
      limit: 2,
      cursor: first.nextCursor,
    });
    expect(first.messages.map((message) => message.text)).toEqual([
      'same-timestamp-newer-id',
      'newest-message',
    ]);
    expect(second.messages.map((message) => message.text)).toEqual([
      'oldest-message',
      'same-timestamp-older-id',
    ]);
    expect(fake.requests.filter((entry) => entry.method === 'chat.history')).toEqual([
      { method: 'chat.history', params: { sessionKey: 'native-recorded-session', limit: 2 } },
      {
        method: 'chat.history',
        params: { sessionKey: 'native-recorded-session', limit: 2, cursor: 'recorded-cursor' },
      },
    ]);

    await expect(adapter.createSession('hermes', { title: 'Recorded bridge session' }))
      .resolves.toEqual(expect.objectContaining({ key: 'bridge-recorded-session', source: 'bridge' }));
    await adapter.patchSession('bridge-recorded-session', { title: 'Title field wins' });
    await adapter.resetSession('bridge-recorded-session');
    await adapter.deleteSession('bridge-recorded-session');
    expect(fake.requests).toEqual(expect.arrayContaining([
      { method: 'sessions.create', params: { title: 'Recorded bridge session' } },
      { method: 'sessions.patch', params: { key: 'bridge-recorded-session', title: 'Title field wins' } },
      { method: 'sessions.reset', params: { key: 'bridge-recorded-session' } },
      { method: 'sessions.delete', params: { key: 'bridge-recorded-session' } },
    ]));
  });

  it('locks the recorded image wrapper, abort call, and aborted terminal event', async () => {
    const fake = new RecordedGateway();
    fake.onConnect = () => fake.emit('connection', { state: 'ready' });
    fake.requestHandler = (method) => method === 'chat.send' ? { runId: 'recorded-run-id' } : {};
    const adapter = new HermesAdapter(connection('hermes', 'attachment'), { gateway: gateway(fake) });
    const connecting = adapter.connect();
    fake.emit('health', hermesAttachmentFixture.firstFrame.payload);
    await connecting;

    const recorded = hermesAttachmentFixture.sendPacket.request.params;
    await expect(adapter.prompt(recorded.sessionKey, {
      text: 'unsupported file',
      idempotencyKey: 'unsupported-file',
      attachments: [{
        type: 'file',
        mimeType: 'application/pdf',
        content: 'cGRm',
        name: 'notes.pdf',
      }],
    })).rejects.toMatchObject({ code: 'unsupported' });
    expect(fake.requests.filter((entry) => entry.method === 'chat.send')).toHaveLength(0);

    await expect(adapter.prompt(recorded.sessionKey, {
      text: recorded.message,
      idempotencyKey: recorded.idempotencyKey,
      attachments: recorded.attachments.map((attachment) => ({
        type: attachment.type as 'image',
        mimeType: attachment.mimeType,
        content: attachment.content,
      })),
    })).resolves.toEqual({ runId: 'recorded-run-id' });
    expect(fake.requests.at(-1)).toEqual({ method: 'chat.send', params: recorded });

    const updates: SessionUpdate[] = [];
    adapter.on('update', (update) => updates.push(update));
    await adapter.cancel(recorded.sessionKey, 'recorded-run-id');
    fake.emit('chatAborted', {
      runId: 'recorded-run-id',
      sessionKey: recorded.sessionKey,
    });
    expect(fake.aborts).toEqual([{ key: recorded.sessionKey, runId: 'recorded-run-id' }]);
    expect(updates).toContainEqual({
      type: 'run_finished',
      sessionKey: recorded.sessionKey,
      runId: 'recorded-run-id',
      stopReason: 'cancelled',
    });
  });

  it('negotiates phone-started Bridge update from the Hermes health capabilities', async () => {
    const status = { id: '5b0c7a0e-3c1f-4e8e-9b2a-6f1d2c3b4a59', state: 'checking', startedAt: 1 };
    const fake = new RecordedGateway();
    fake.onConnect = () => fake.emit('connection', { state: 'ready' });
    fake.requestHandler = method => method === 'bridge.update.start' ? { accepted: true, status } : { ok: true };
    const adapter = new HermesAdapter(connection('hermes', 'remote-update'), { gateway: gateway(fake) });
    const connecting = adapter.connect();
    fake.emit('health', { status: 'ok', hermesApiReachable: true, capabilities: ['bridge.capabilities.v2', 'hermes.multi-session.v2', 'bridge.remote-update.v1'] });
    await connecting;
    expect(adapter.capabilities.bridgeRemoteUpdate).toBe(true);
    await expect(adapter.bridgeUpdate!.start()).resolves.toEqual({ accepted: true, status });
    expect(fake.requests).toEqual([{ method: 'bridge.update.start', params: {} }]);
    fake.emit('health', { status: 'ok', hermesApiReachable: true, capabilities: ['bridge.capabilities.v2', 'hermes.multi-session.v2'] });
    expect(adapter.capabilities.bridgeRemoteUpdate).toBe(false);
    expect(adapter.bridgeUpdate).toBeUndefined();
  });

  it('downgrades an old Bridge to one read-only main session', async () => {
    const fake = new RecordedGateway();
    fake.onConnect = () => fake.emit('connection', { state: 'ready' });
    const adapter = new HermesAdapter(connection('hermes', 'legacy'), { gateway: gateway(fake) });
    const connecting = adapter.connect();
    fake.emit('health', {
      status: 'ok',
      hermesApiReachable: true,
      capabilities: ['bridge.capabilities.v2'],
    });
    await connecting;

    expect(adapter.capabilities.sessions).toBe(false);
    expect(adapter.capabilities.sessionCreate).toBe(false);
    expect(adapter.connection.bridgeOutdated).toBe(true);
    await expect(adapter.listSessions()).resolves.toEqual([expect.objectContaining({
      key: 'main',
      allowedActions: { rename: false, reset: false, delete: false, pin: true },
    })]);
    await expect(adapter.createSession('hermes')).rejects.toMatchObject({ code: 'unsupported' });
    expect(fake.requests).toEqual([]);
  });

  it('keeps local pinning for legacy sessions and every action for Bridge-created main sessions', () => {
    expect(legacyHermesMainSession('hermes-legacy').allowedActions).toEqual({
      rename: false,
      reset: false,
      delete: false,
      pin: true,
    });
    expect(mapHermesSession('hermes-recorded', {
      key: 'main',
      source: 'bridge',
    }).allowedActions).toEqual({
      rename: true,
      reset: true,
      delete: true,
      pin: true,
    });
  });

  it('reports Hermes last message time as the activity clock', () => {
    expect(mapHermesSession('hermes-recorded', { key: 'main', updatedAt: 1_234 })).toMatchObject({
      updatedAt: 1_234,
      lastActivityAt: 1_234,
    });
    expect(mapHermesSession('hermes-recorded', { key: 'main' })).toMatchObject({
      updatedAt: null,
      lastActivityAt: null,
    });
    expect(mapHermesSession('hermes-recorded', { key: 'main', updatedAt: 999, lastActivityAt: 100 }).lastActivityAt).toBe(100);
    expect(mapHermesSession('hermes-recorded', { key: 'main', updatedAt: 999, lastActivityAt: null }).lastActivityAt).toBeNull();
    expect(legacyHermesMainSession('hermes-legacy').lastActivityAt).toBeNull();
  });

  it('renders a recorded local slash-command acknowledgement as a system event', async () => {
    const fake = new RecordedGateway();
    fake.requestHandler = (_method, params) => {
      const runId = (params as { idempotencyKey: string }).idempotencyKey;
      fake.emit('chatRunStart', { runId, sessionKey: 'main' });
      fake.emit('chatFinal', {
        runId,
        sessionKey: 'main',
        message: { role: 'assistant', content: 'Model switched' },
      });
      return { runId };
    };
    const adapter = new HermesAdapter(connection('hermes', 'command'), { gateway: gateway(fake) });
    const updates: SessionUpdate[] = [];
    adapter.on('update', (update) => updates.push(update));

    await adapter.prompt('main', { text: '/model fixture', idempotencyKey: 'command-run' });

    expect(updates).toContainEqual({
      type: 'system_event',
      sessionKey: 'main',
      kind: 'command_ack',
      text: 'Model switched',
      timestampMs: expect.any(Number),
    });
    expect(updates).toContainEqual({
      type: 'run_finished',
      sessionKey: 'main',
      runId: 'command-run',
      stopReason: 'end_turn',
      message: undefined,
      usage: undefined,
    });
  });

  it('exposes every management group allowed by the Hermes capability matrix', async () => {
    const fake = new RecordedGateway();
    const adapter = new HermesAdapter(connection('hermes', 'management'), { gateway: gateway(fake) });
    expect(adapter.capabilities.cron).toBe(true);
    expect(adapter.management.models?.list).toBeDefined();
    expect(adapter.management.skills?.status).toBeDefined();
    expect(adapter.management.skills?.discover).toBeDefined();
    expect(adapter.management.cron?.list).toBeDefined();
    expect(adapter.management.cron?.add).toBeDefined();
    expect(adapter.management.agents?.list).toBeDefined();
    expect(adapter.management.agents?.files?.list).toBeDefined();
    expect(adapter.management.usage?.sessions).toBeDefined();
    expect(adapter.management.usage?.cost).toBeDefined();
    expect(adapter.capabilities.sessions).toBe(true);
    expect(HERMES_MULTI_SESSION_CAPABILITY).toBe('hermes.multi-session.v2');
  });
});

it.each(['openclaw', 'hermes'] as const)('keeps %s usage requests in the backend-owned agent scope', async (backend) => {
  const fake = Object.assign(new RecordedGateway(), {
    fetchUsage: jest.fn(async () => ({})),
    fetchCostSummary: jest.fn(async () => ({})),
  });
  const adapter = backend === 'openclaw'
    ? new OpenClawAdapter(connection(backend), { gateway: gateway(fake) })
    : new HermesAdapter(connection(backend), { gateway: gateway(fake) });
  const dates = { startDate: '2026-09-06', endDate: '2026-09-06' };
  const input = { ...dates, agentId: backend === 'openclaw' ? 'ui-operator' : 'hermes' };
  await adapter.management.usage?.sessions?.(input);
  await adapter.management.usage?.cost?.(input);
  expect(fake.fetchUsage).toHaveBeenCalledWith(backend === 'openclaw' ? { ...input, ...usageTimeZone() } : dates);
  expect(fake.fetchCostSummary).toHaveBeenCalledWith(backend === 'openclaw' ? { ...input, ...usageTimeZone() } : dates);
});

it('exposes OpenClaw skill document operations only when the current handshake advertises each method', async () => {
  const supported = new Set<string>();
  const fake = Object.assign(new RecordedGateway(), {
    supportsMethod: (method: string) => supported.has(method),
    getSkillDetail: jest.fn(async () => ({ content: '# source', editable: false })),
    updateSkillContent: jest.fn(async () => ({ ok: true })),
  });
  const adapter = new OpenClawAdapter(connection('openclaw'), { gateway: gateway(fake) });
  expect(adapter.management.skills?.get).toBeUndefined();
  expect(adapter.management.skills?.updateContent).toBeUndefined();
  supported.add('skills.get');
  await adapter.management.skills?.get?.('sample', { agentId: 'work' });
  expect(fake.getSkillDetail).toHaveBeenCalledWith('sample', { agentId: 'work' });
  expect(adapter.management.skills?.updateContent).toBeUndefined();
  supported.add('skills.content.update');
  await adapter.management.skills?.updateContent?.('sample', '# changed', 'work');
  expect(fake.updateSkillContent).toHaveBeenCalledWith('sample', '# changed', 'work');
  supported.clear();
  expect(adapter.management.skills?.get).toBeUndefined();
  expect(adapter.management.skills?.updateContent).toBeUndefined();
  const hermes = new HermesAdapter(connection('hermes'), { gateway: gateway(fake) });
  expect(hermes.management.skills?.get).toBeDefined();
  expect(hermes.management.skills?.updateContent).toBeDefined();
});
