import { renderHook } from '@testing-library/react-native';
import { itemKey, type Open } from '@clawket/inbox';
import { sourceIdOf } from '../inbox-source/ids';
import type { Way } from './open-queue';
import { useOpenings } from './openings';

const mockOpenPage = jest.fn();
jest.mock('./pages', () => ({ openPage: (_: unknown, page: unknown) => mockOpenPage(page) }));
let route: (open: Open) => Way = () => 'page';
const mockShell = jest.fn((next: typeof route) => { route = next; });
const mockServices = {
  activeRouteName: 'Roster', announcementVisible: false, paywallVisible: false, permissionsLoading: false, navigationReady: true,
  classic: {}, connections: { initialized: true, connections: [{ id: 'one', backendKind: 'openclaw' }] },
  openings: { first: undefined as Open | undefined, waitingForShare: false, shell: mockShell },
  rootNavigationRef: { isReady: () => true, navigate: jest.fn() },
};
jest.mock('../app/services-context', () => ({ useAppServices: () => mockServices }));

const link = 'l0001020304050607';
const print = 'fingerprint';
const conv = (agent: string): Open => ({ do: 'conv', key: itemKey(link, `${agent}:agent:main:main`), draft: 'Yes' });
const drop = jest.fn();
const base = {
  drop, face: 'home' as const, hasPage: true, onUnavailable: jest.fn(), open: false, prints: new Map([[sourceIdOf('one'), print]]),
  store: { list: () => ({ items: [], host: { agents: [], replaces: [{ agent: 'openclaw', fp: print }] } }) as never },
};
beforeEach(() => { jest.clearAllMocks(); mockServices.paywallVisible = false; });

test('a notification from an assistant opens its own page, one from a coding Agent the page of the computers', () => {
  renderHook(() => useOpenings(base));
  expect(route(conv('codex'))).toBe('page');
  expect(route({ do: 'pair', link: 'example' })).toBe('page');
  const open = route(conv('openclaw'));
  expect(open).toEqual(expect.any(Function));
  (open as () => void)();
  expect(drop).toHaveBeenCalled();
  expect(mockOpenPage).toHaveBeenCalledWith({ name: 'thread', key: itemKey(sourceIdOf('one'), 'openclaw:agent:main:main'), draft: 'Yes' });
  (route({ do: 'home' }) as () => void)();
  expect(mockServices.rootNavigationRef.navigate).toHaveBeenCalledWith('Roster');
});

test('waits for the fingerprints and for whatever lies above, and leaves an assistant without a pairing to the page', () => {
  const view = renderHook((props: Parameters<typeof useOpenings>[0]) => useOpenings(props), { initialProps: { ...base, prints: undefined } });
  expect(route(conv('openclaw'))).toBe('wait');
  mockServices.paywallVisible = true;
  view.rerender(base);
  expect(route(conv('openclaw'))).toBe('wait');
  expect(view.result.current.isResting).toBe(false);
  mockServices.paywallVisible = false;
  mockServices.connections.initialized = false;
  view.rerender(base);
  expect(route(conv('openclaw'))).toBe('wait');
  mockServices.connections.initialized = true;
  view.rerender({ ...base, prints: new Map() });
  expect(route(conv('openclaw'))).toBe('page');
  expect(view.result.current.isResting).toBe(true);
  view.rerender({ ...base, face: 'chats' });
  expect(route({ do: 'home' })).toBe('page');
});

test('says once that a phone without the page cannot open it, and never waits for that page', () => {
  const onUnavailable = jest.fn();
  mockServices.openings.first = conv('codex');
  const view = renderHook(() => useOpenings({ ...base, hasPage: false, onUnavailable }));
  expect(view.result.current.wantsPage).toBe(false);
  expect(route(conv('codex'))).toBe(onUnavailable);
  expect(route(conv('openclaw'))).not.toBe(onUnavailable);
  mockServices.openings.first = undefined;
});
