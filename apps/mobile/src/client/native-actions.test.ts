import { renderHook } from '@testing-library/react-native';
import type { Access, FromHost } from '@clawket/inbox';
import { sourceIdOf } from '../inbox-source/ids';
import { useNativeActions } from './native-actions';

jest.mock('./media-actions', () => ({ MediaActions: class { receive() { return false; } reset() {} } }));

const mockPresent = jest.fn(() => true);
const mockSwitch = jest.fn(async () => true);
const mockServices = {
  isPro: false, paywallVisible: false, presentPaywall: mockPresent,
  entitlement: { freeConnectionId: 'one' },
  connections: { connections: [{ id: 'two', backendKind: 'hermes' }] },
  resolveConnectionFreeSlot: jest.fn(() => ({ current: false, switching: false, switchAvailable: true })),
  switchToFreeConnection: mockSwitch,
};
jest.mock('../app/services-context', () => ({ useAppServices: () => mockServices }));

const two = sourceIdOf('two');
const pro = { v: 1, run: 'run', t: 'pro', ask: '1', feature: 'conversation', key: two + '/hermes:session' } as const;
const free = { v: 1, run: 'run', t: 'free', ask: '1', source: two, agent: 'hermes' } as const;
const initial = { full: false, canAdd: false, rules: [] };
function screen() {
  const received: FromHost[] = [];
  const send = (m: FromHost) => received.push(m);
  const hook = renderHook((access: Access) => useNativeActions(send, access), { initialProps: initial as Access });
  return { ...hook, received };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockServices.isPro = false;
  mockServices.paywallVisible = false;
  mockServices.entitlement.freeConnectionId = 'one';
});

it.each([true, false])('answers after the paywall closes, with the actual rights (purchased %s)', (purchased) => {
  const { result, received, rerender } = screen();
  expect(result.current.receive(pro)).toBe(true);
  expect(mockPresent).toHaveBeenCalledWith('gatewayConnections');
  mockServices.paywallVisible = true;
  rerender(initial);
  mockServices.isPro = purchased;
  const after = { ...initial, full: purchased };
  rerender(after);
  expect(received).toEqual([]);
  mockServices.paywallVisible = false;
  rerender(after);
  expect(received).toEqual([
    { t: 'access', access: after },
    { t: 'answer', ask: '1', ok: true, r: { open: purchased } },
  ]);
});

it('drops a paywall callback on page reset and refuses simultaneous requests', () => {
  const { result, received, rerender } = screen();
  result.current.receive(pro);
  result.current.receive({ ...pro, ask: '2' });
  expect(mockPresent).toHaveBeenCalledTimes(1);
  mockServices.paywallVisible = true;
  rerender(initial);
  result.current.reset();
  mockServices.paywallVisible = false;
  rerender(initial);
  expect(received).toEqual([{ t: 'answer', ask: '2', ok: false, code: 'busy' }]);
});

it('refuses the wrong backend and a slot still cooling down, waits for the actual switch', () => {
  const { result, received, rerender } = screen();
  result.current.receive({ ...free, agent: 'openclaw' });
  mockServices.resolveConnectionFreeSlot.mockReturnValueOnce({ current: false, switching: false, switchAvailable: false });
  result.current.receive({ ...free, ask: '2' });
  expect(mockSwitch).not.toHaveBeenCalled();
  result.current.receive({ ...free, ask: '3' });
  expect(mockSwitch).toHaveBeenCalledWith('two');
  expect(received).toEqual([
    { t: 'answer', ask: '1', ok: false, code: 'denied' },
    { t: 'answer', ask: '2', ok: false, code: 'denied' },
  ]);
  mockServices.entitlement.freeConnectionId = 'two';
  const after: Access = { ...initial, rules: [{ source: two, level: 'open' }] };
  rerender(after);
  expect(received.slice(-2)).toEqual([
    { t: 'access', access: after },
    { t: 'answer', ask: '3', ok: true, r: after },
  ]);
});
