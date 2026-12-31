import { normalizePairableBackendKind, resolveOnboardingRouteStatus } from './route-model';

const operation = { active: true, phase: 'waiting_bridge', targetConnectionId: 'new', method: 'code' } as const;
const own = { activeConnectionId: 'new', operation };

it('keeps every pairable Agent and defaults to OpenClaw', () => {
  expect(normalizePairableBackendKind('deepseek-harness')).toBe('deepseek-harness');
  expect(normalizePairableBackendKind(undefined)).toBe('openclaw');
});

it('describes only the connection this pairing made', () => {
  expect(resolveOnboardingRouteStatus({ activeState: 'offline', activeConnectionId: 'old', operation: { ...operation, active: false } })).toEqual({ kind: 'idle' });
  expect(resolveOnboardingRouteStatus({ activeState: 'offline', activeConnectionId: 'old', operation })).toEqual({ kind: 'connecting', phase: 'waiting_bridge' });
  expect(resolveOnboardingRouteStatus({ activeState: 'ready', activeConnectionId: 'old', operation: { ...operation, targetConnectionId: null, phase: 'pairing' } }))
    .toEqual({ kind: 'connecting', phase: 'pairing' });
});

it('follows that connection until it is ready', () => {
  expect(resolveOnboardingRouteStatus({ ...own, activeState: 'connecting' })).toEqual({ kind: 'connecting', phase: 'waiting_bridge' });
  expect(resolveOnboardingRouteStatus({ ...own, activeState: 'reconnecting' })).toEqual({ kind: 'offline' });
  expect(resolveOnboardingRouteStatus({ ...own, activeState: 'ready' })).toEqual({ kind: 'connecting', phase: 'ready' });
});

it('never blames the code for a connection that already exists', () => {
  expect(resolveOnboardingRouteStatus({ ...own, activeState: 'error', runtimeError: 'pairing code expired' }))
    .toEqual({ kind: 'error', failure: { kind: 'server', method: 'code' } });
  expect(resolveOnboardingRouteStatus({ ...own, activeState: 'error', runtimeError: 'bridge is away' }))
    .toEqual({ kind: 'error', failure: { kind: 'computer', method: 'code' } });
});
