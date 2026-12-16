import { buildOpenClawDirectRecord, connectOpenClawDirect, normalizeOpenClawDirectUrl, classifyOpenClawDirectFailure } from './openclaw-direct';

const draft = { mode: 'local', url: 'ws://192.168.1.2:18789', authMethod: 'token', credential: 'secret' } as const;
const descriptor = (id: string, backendKind = 'openclaw', transportKind = 'local') => ({ id, backendKind, transportKind, label: 'My computer' });
function runtime(records: Array<{ id: string; backendKind: string; transportKind: string; url: string }> = []) {
  const state = { connections: records.map(r => descriptor(r.id, r.backendKind, r.transportKind)), activeConnectionId: null as string | null };
  return {
    getSnapshot: () => state,
    getRuntimeConnectionRecord: jest.fn(async (id: string) => records.find(r => r.id === id)),
    replaceConnection: jest.fn(async (id: string, _input: unknown, onSaved?: (connection: ReturnType<typeof descriptor>) => void) => { const saved = descriptor(id); onSaved?.(saved); return saved; }),
    addConnection: jest.fn(async (_input: unknown, onSaved?: (connection: ReturnType<typeof descriptor>) => void) => { state.activeConnectionId = 'new'; const saved = descriptor('new'); onSaved?.(saved); return saved; }),
    activate: jest.fn(async (id: string) => { state.activeConnectionId = id; }),
    probeActive: jest.fn(async () => true),
    pauseConnection: jest.fn(async () => { state.activeConnectionId = null; }),
  };
}
const connect = (r: ReturnType<typeof runtime>, overrides = {}) => connectOpenClawDirect({ runtime: r as never, draft, isCurrent: () => true, onSaved: jest.fn(), ...overrides });

describe('OpenClaw direct connections', () => {
  function withFirstAdapter(patch: Record<string, unknown> = {}) {
    const r = runtime();
    r.addConnection.mockImplementation(async (_input, onSaved) => {
      const saved = descriptor('new');
      onSaved?.(saved);
      Object.assign(r.getSnapshot(), {
        initialized: true, activeConnectionId: saved.id, connections: [saved], activeState: 'ready',
        activeAdapter: { connection: saved, state: 'ready' }, ...patch,
      });
      return saved;
    });
    return r;
  }
  it('probes the newly connected first adapter without another activation', async () => {
    const r = withFirstAdapter();
    await expect(connect(r)).resolves.toMatchObject({ id: 'new' });
    expect(r.activate).not.toHaveBeenCalled();
    expect(r.probeActive).toHaveBeenCalledTimes(1);
    expect(r.probeActive).toHaveBeenCalledWith(12_000);
  });
  it.each([
    { switching: true }, { recovering: true }, { recoveryFailed: true }, { activePairingRequired: true },
    { activeConnectionId: 'other' }, { activeState: 'connecting' }, { pausedConnectionIds: ['new'] },
    { connections: [descriptor('new'), descriptor('other')] }, { error: { operation: 'connect' } },
    { activeAdapter: null }, { activeAdapter: { connection: descriptor('new'), state: 'connecting' } },
    { activeAdapter: { connection: descriptor('other'), state: 'ready' } },
    { activeAdapter: { connection: descriptor('new', 'openclaw', 'relay'), state: 'ready' } },
    { activeAdapter: { connection: descriptor('new', 'hermes'), state: 'ready' } },
  ])('still activates before the probe for an unsettled or different adapter %j', async patch => {
    const r = withFirstAdapter(patch);
    await connect(r);
    expect(r.activate).toHaveBeenCalledWith('new');
    expect(r.activate.mock.invocationCallOrder[0]).toBeLessThan(r.probeActive.mock.invocationCallOrder[0]);
  });
  it('keeps the activation step on a retry even when the old record disappeared', async () => {
    const r = withFirstAdapter();
    await connect(r, { retryConnectionId: 'removed' });
    expect(r.activate).toHaveBeenCalledWith('new');
  });
  it('retires a first connection abandoned during its probe', async () => {
    const r = withFirstAdapter();
    let current = true;
    r.probeActive.mockImplementation(async () => { current = false; return true; });
    await expect(connect(r, { isCurrent: () => current })).resolves.toBeNull();
    expect(r.activate).not.toHaveBeenCalled();
    expect(r.pauseConnection).toHaveBeenCalledWith('new');
  });
  it.each([
    ['192.168.1.2:18789', 'ws://192.168.1.2:18789/'],
    ['http://host.local:18789/socket', 'ws://host.local:18789/socket'],
    ['https://machine.tailnet.ts.net', 'wss://machine.tailnet.ts.net/'],
    ['ws://100.64.0.1:18789', 'ws://100.64.0.1:18789/'],
    ['ws://[fd7a:115c:a1e0::1]:18789', 'ws://[fd7a:115c:a1e0::1]:18789/'],
  ])('normalizes %s without downgrading TLS', (input, output) => expect(normalizeOpenClawDirectUrl(input)).toBe(output));
  it.each(['', 'ftp://host', 'ws://a:b@host', 'ws://host?token=secret', 'ws://host#secret', 'ws://host:99999', 'ws://bad host', 'wss://'])('rejects unsafe or malformed input %s', input => {
    expect(() => normalizeOpenClawDirectUrl(input)).toThrow('invalid_direct_url');
  });
  it('saves one credential and keeps backend separate from each transport', () => {
    for (const mode of ['local', 'tailscale', 'custom'] as const) {
      const record = buildOpenClawDirectRecord({ ...draft, mode, authMethod: 'password', credential: ' password ' });
      expect(record).toMatchObject({ backendKind: 'openclaw', transportKind: mode, auth: { password: 'password' } });
      expect(record.auth?.token).toBeUndefined();
    }
    expect(() => buildOpenClawDirectRecord({ ...draft, credential: '  ' })).toThrow('missing_direct_credential');
  });
  it('reuses an endpoint and replaces obsolete auth, preserving its label', async () => {
    const r = runtime([{ id: 'old', backendKind: 'openclaw', transportKind: 'tailscale', url: draft.url + '/' }]);
    await connect(r, { draft: { ...draft, authMethod: 'password', credential: 'new-password' } });
    expect(r.replaceConnection).toHaveBeenCalledWith('old', expect.objectContaining({ auth: { password: 'new-password' }, label: 'My computer' }), expect.any(Function));
    expect(r.addConnection).not.toHaveBeenCalled();
    expect(r.activate).toHaveBeenCalledWith('old');
  });
  it('does not overwrite Relay or another backend, even with a retry ID', async () => {
    const r = runtime([{ id: 'relay', backendKind: 'openclaw', transportKind: 'relay', url: draft.url }, { id: 'hermes', backendKind: 'hermes', transportKind: 'local', url: draft.url }]);
    await connect(r, { retryConnectionId: 'relay' });
    expect(r.getRuntimeConnectionRecord).not.toHaveBeenCalled();
    expect(r.addConnection).toHaveBeenCalled();
  });
  it('retires a saved but cancelled first connection before it can activate', async () => {
    const r = runtime(); let current = true;
    r.addConnection.mockImplementation(async (_input, onSaved) => { current = false; r.getSnapshot().activeConnectionId = 'new'; const saved = descriptor('new'); onSaved?.(saved); return saved; });
    expect(await connect(r, { isCurrent: () => current })).toBeNull();
    expect(r.pauseConnection).toHaveBeenCalledWith('new');
    expect(r.activate).not.toHaveBeenCalled();
  });
  it('does not pause an unrelated connection when an old probe finishes after leaving', async () => {
    const r = runtime(); let current = true;
    r.probeActive.mockImplementation(async () => { current = false; r.getSnapshot().activeConnectionId = 'other'; return true; });
    expect(await connect(r, { isCurrent: () => current })).toBeNull();
    expect(r.pauseConnection).not.toHaveBeenCalled();
  });
  it('never lets a timed-out probe pause a newer retry of the same saved connection', async () => {
    const r = runtime([{ id: 'old', backendKind: 'openclaw', transportKind: 'local', url: draft.url }]);
    let current = true; let finish!: (value: boolean) => void; let entered!: () => void;
    const probing = new Promise<void>(resolve => { entered = resolve; });
    r.probeActive.mockImplementationOnce(() => new Promise<boolean>(resolve => { finish = resolve; entered(); }));
    const oldAttempt = connect(r, { isCurrent: () => current });
    await probing; current = false;
    await connect(r); finish(true);
    expect(await oldAttempt).toBeNull(); expect(r.pauseConnection).not.toHaveBeenCalled();
  });
  it('does not let a late save callback reclaim a successor retry', async () => {
    const r = runtime([{ id: 'old', backendKind: 'openclaw', transportKind: 'local', url: draft.url }]);
    let current = true; let finish!: () => void; let entered!: () => void;
    const saving = new Promise<void>(resolve => { entered = resolve; });
    r.replaceConnection.mockImplementationOnce((id, _input, onSaved) => new Promise(resolve => {
      finish = () => { const saved = descriptor(id); onSaved?.(saved); resolve(saved); }; entered();
    }));
    const oldAttempt = connect(r, { isCurrent: () => current });
    await saving; current = false;
    await connect(r); finish();
    expect(await oldAttempt).toBeNull(); expect(r.pauseConnection).not.toHaveBeenCalled();
  });
  it.each([
    [{ message: 'pairing required' }, 'pairing_required'],
    [{ code: 'PAIRING_REQUIRED' }, 'pairing_required'],
    [{ message: 'auth_rejected: token mismatch' }, 'unauthorized'],
    [new Error('invalid token'), 'unauthorized'],
    [{ message: 'Gateway connection timeout' }, 'network'],
    [new Error('other raw private details'), 'server'],
  ])('classifies Gateway failures without displaying raw details', (error, category) => {
    expect(classifyOpenClawDirectFailure(error)).toBe(category);
  });

});
