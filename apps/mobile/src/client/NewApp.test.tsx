import React from 'react';
import { Platform } from 'react-native';
import { act, render } from '@testing-library/react-native';
import type { Down, LinkRef } from '@clawket/inbox';
import { NewApp } from './NewApp';
import { PageStore } from './kept';
import type { ClientShell } from './shell';

const mockReveal = jest.fn();
jest.mock('./android-start', () => ({ show: mockReveal }));
let mockLinks: LinkRef[] | undefined;
let mockOpen = false;
let mockWantsPage = false;
let mockTaken = true;
const mockLayer = { enter: jest.fn(), leave: jest.fn(), drop: jest.fn() };
const mockOpenings = {
  first: undefined as object | undefined, claim: jest.fn(),
  page: jest.fn(), detach: jest.fn(), setLinks: jest.fn(), done: jest.fn(), sent: jest.fn(),
};
const mockServices = {
  openings: mockOpenings, translate: (key: string) => key,
  activeRouteName: 'Roster' as string | null, navigationReady: true, classic: {}, permissionsLoading: false,
  rootNavigationRef: { reset: jest.fn(), navigate: jest.fn() }, openExternalUrl: jest.fn(),
  connections: { initialized: false, connections: [] as { id: string; backendKind: string; label?: string }[], roster: [] },
};
const mockFacts = new Map<string, object>();
const mockSources = {
  sources: [] as { id: string; kind: string }[], receive: jest.fn(), reset: jest.fn(), prints: new Map(),
  assistants: { subscribe: () => () => undefined, now: () => mockFacts },
  access: { full: false, canAdd: true, rules: [] },
};
const mockNative = { receive: jest.fn(), reset: jest.fn(), can: {} };
const mockDisk = new Map<string, string>();
const mockStore = jest.fn(() => new PageStore({
  read: (name) => mockDisk.get(name) ?? null,
  write: (name, value) => { if (value === null) mockDisk.delete(name); else mockDisk.set(name, value); },
}));
const mockMessages: Down[] = [];
const mockApi = { injectJavaScript(script: string) {
  Function('window', script)({ __clawket: (json: string) => mockMessages.push(JSON.parse(json)) });
} };
let mockDemo = false;
let mockBack: (() => boolean) | undefined;

jest.mock('react-native', () => ({
  ...jest.requireActual('react-native'), View: 'View', Platform: { OS: 'android' },
  BackHandler: { addEventListener: (_: string, cb: () => boolean) => {
    mockBack = cb;
    return { remove: () => { mockBack = undefined; } };
  } },
}));
jest.mock('expo-modules-core', () => ({ requireNativeViewManager: () => 'Surface' }));
jest.mock('expo-application', () => ({ applicationId: 'com.p697.clawket.qa' }));
jest.mock('expo-status-bar', () => ({ StatusBar: () => null }));
jest.mock('react-native-webview', () => {
  const react = require('react');
  return { WebView: react.forwardRef((props: Record<string, unknown>, ref: unknown) => {
    react.useImperativeHandle(ref, () => mockApi);
    return react.createElement('WebView', props);
  }) };
});
const mockNavigator = jest.fn((_props: object) => null);
jest.mock('../app/ClassicApp', () => ({ PhoneNavigator: (props: object) => mockNavigator(props) }));
jest.mock('../app/services-context', () => ({ useAppServices: () => mockServices }));
jest.mock('../app/launch-loading', () => ({ LaunchLoading: () => require('react').createElement('View', { testID: 'opening' }) }));
jest.mock('../config/public', () => ({ isClientDemoEnabled: () => mockDemo }));
jest.mock('./media', () => ({ importShare: jest.fn() }));
jest.mock('./source-host', () => ({ useSourceHost: () => mockSources }));
jest.mock('../services/incoming-share', () => ({ IncomingShareStore: { remove: jest.fn() } }));
jest.mock('./notices', () => ({ useNotices: () => ({ can: {}, receive: jest.fn(), reset: jest.fn(), taken: mockTaken }) }));
jest.mock('./voice', () => ({ useVoiceActions: () => ({ can: {}, receive: jest.fn(), reset: jest.fn() }) }));
jest.mock('./native-actions', () => ({ useNativeActions: () => mockNative }));
jest.mock('./system-actions', () => ({ answer: jest.fn() }));
jest.mock('./page-disk', () => ({ pageStore: () => mockStore() }));
jest.mock('../link/use-upgrade', () => ({ useUpgrade: () => () => false }));
jest.mock('../link/use-links', () => ({
  useSavedLinks: () => ({ links: mockLinks, failed: false, read: jest.fn(), setLinks: jest.fn() }), useLinks: () => () => false,
}));
jest.mock('./layer', () => ({ useLayer: () => ({ ...mockLayer, open: mockOpen, progress: { value: 0 }, reduceMotion: false }) }));
jest.mock('./openings', () => ({ useOpenings: () => ({ isResting: mockServices.activeRouteName === 'Roster' && !mockOpen, wantsPage: mockWantsPage }) }));
jest.mock('./EdgePull', () => ({ EdgePull: () => null }));
jest.mock('./ClientFailure', () => ({ ClientFailure: () => 'failure' }));
jest.mock('react-native-reanimated', () => ({ __esModule: true, default: { View: 'View' }, useAnimatedStyle: () => ({}) }));
jest.mock('../theme', () => ({ useAppTheme: () => ({ theme: { colors: {} } }) }));
const mockAlert = jest.fn();
jest.mock('../utils/notice-alert', () => ({ showNoticeAlert: (...args: unknown[]) => mockAlert(...args) }));
jest.mock('./drafts', () => ({ Drafts: class { stop() {} async restore() {} } }));
jest.mock('./environment', () => ({
  useEnvironment: () => ({ active: true, values: { online: false, language: 'zh-Hans' } }),
}));

const link: LinkRef = {
  id: 'l1234567812345678', room: 'example', name: 'Home', pub: 'test', key: 'phone', near: [], invited: 'example.org', relay: 'example.org',
};
const root = 'file:///android_asset/client/';
const page = { root, uri: root + 'index.html' };
function mount(info: typeof page | null = page) {
  const build = () => <NewApp page={info} />;
  const view = render(build());
  const props = () => view.UNSAFE_getByType('WebView' as never).props;
  const load = () => act(() => props().onLoadStart({ nativeEvent: { url: page.uri } }));
  const post = (fields: object) => {
    const run = [...mockMessages].reverse().find(m => m.t === 'boot')?.run ?? '';
    act(() => props().onMessage({ nativeEvent: { url: 'null', data: JSON.stringify({ v: 1, run, ...fields }) } }));
  };
  const hello = () => post({ t: 'hello', ui: '4.0.0', run: '' });
  const hasPage = () => view.UNSAFE_queryAllByType('WebView' as never).length > 0;
  return { view, props, load, post, hello, hasPage, redraw: () => view.rerender(build()) };
}
const shell = () => (mockNavigator.mock.calls.at(-1)?.[0] as { shell: ClientShell } | undefined)?.shell;
const wait = (ms: number) => act(() => { jest.advanceTimersByTime(ms); });
/** What the last launch left behind. */
const remember = (face: string, mine = 0) => mockStore().keepShell({ face, mine });
const originalFrame = global.requestAnimationFrame;
const originalCancel = global.cancelAnimationFrame;
beforeEach(() => {
  global.requestAnimationFrame = callback => setTimeout(() => callback(Date.now()), 16) as unknown as number;
  global.cancelAnimationFrame = id => clearTimeout(id);
  Object.assign(globalThis, { __DEV__: false });
  mockMessages.length = 0;
  mockServices.activeRouteName = 'Roster';
  mockServices.connections = { initialized: false, connections: [], roster: [] };
  mockSources.sources = [];
  mockDemo = false;
  mockLinks = [];
  mockOpen = false;
  mockWantsPage = false;
  mockTaken = true;
  mockOpenings.first = undefined;
  mockOpenings.claim.mockReset();
  mockDisk.clear();
  mockFacts.clear();
  jest.clearAllMocks();
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
  global.requestAnimationFrame = originalFrame;
  global.cancelAnimationFrame = originalCancel;
});

describe('with coding Agents only', () => {
beforeEach(() => remember('chats'));

it('commits the page before the native stack and cancels a pending mount', () => {
  const first = mount();
  expect(first.props().source.uri).toBe(page.uri);
  expect(mockNavigator).not.toHaveBeenCalled();
  first.view.unmount();
  act(() => { jest.advanceTimersByTime(40); });
  expect(mockNavigator).not.toHaveBeenCalled();

  const next = mount();
  act(() => { jest.advanceTimersByTime(40); });
  expect(mockNavigator).toHaveBeenCalledWith({ shell: expect.objectContaining({ face: 'chats', isNew: false }) });
  next.view.unmount();
});

it('boots without waiting for a registry, then overlays native pages and handles Android back in the right order', () => {
  const { view, props, load, hello, post, redraw } = mount();
  expect(props()).toMatchObject({
    allowFileAccess: false, allowFileAccessFromFileURLs: false, setSupportMultipleWindows: false, mixedContentMode: 'never',
    allowUniversalAccessFromFileURLs: false, domStorageEnabled: false, scrollEnabled: true, textZoom: 100, decelerationRate: 0.998,
  });
  expect(props().onShouldStartLoadWithRequest({ url: 'https://example.org' })).toBe(false);
  expect(props().onShouldStartLoadWithRequest({ url: page.uri })).toBe(true);
  expect(mockReveal).not.toHaveBeenCalled();
  load();
  expect(mockReveal).toHaveBeenCalledTimes(1);
  hello();
  expect(mockMessages[0]).toMatchObject({ t: 'boot', prefs: {}, sources: [] });
  expect(view.getByTestId('opening')).toBeTruthy();
  post({ t: 'painted', what: 'start' });
  expect(view.queryByTestId('opening')).toBeNull();
  mockServices.connections = { initialized: true, connections: [{ id: 'one', backendKind: 'codex' }], roster: [] };
  mockSources.sources = [{ id: 'c1', kind: 'connection' }];
  redraw();
  expect(mockMessages).toContainEqual(expect.objectContaining({ t: 'sources', sources: mockSources.sources }));
  post({ t: 'nav', view: 'home', depth: 0, modal: false });
  expect(mockBack).toBeUndefined();
  post({ t: 'nav', view: 'home', depth: 0, modal: true });
  expect(mockBack?.()).toBe(true);
  expect(mockMessages.at(-1)?.t).toBe('back');
  mockServices.activeRouteName = 'Thread';
  redraw();
  expect(mockMessages).toContainEqual(expect.objectContaining({ t: 'cover', on: true }));
  expect(mockBack).toBeUndefined();
  expect(mockSources.reset).not.toHaveBeenCalled();
  view.unmount();
  expect(mockNative.reset).toHaveBeenCalled();
});

it('waits for the paired computers before choosing onboarding or delivering a shared file', () => {
  mockLinks = undefined;
  mockServices.connections.initialized = true;
  const { view, load, hello, post, redraw } = mount();
  load();
  hello();
  expect(mockMessages).toHaveLength(0);
  expect(mockServices.rootNavigationRef.reset).not.toHaveBeenCalled();
  expect(mockOpenings.setLinks).not.toHaveBeenCalled();
  mockLinks = [link];
  redraw();
  hello();
  expect(mockMessages[0]).toMatchObject({ t: 'boot', links: mockLinks });
  expect(mockServices.rootNavigationRef.reset).not.toHaveBeenCalled();
  expect(mockOpenings.setLinks).toHaveBeenCalledWith(mockLinks, expect.any(Function));
  post({ t: 'painted', what: 'live' });
  expect(mockOpenings.page).toHaveBeenLastCalledWith(expect.any(Function), true, true, false);
  post({ t: 'nav', view: 'home', depth: 0, modal: true });
  expect(mockOpenings.page).toHaveBeenLastCalledWith(expect.any(Function), true, false, true);
  post({ t: 'share/done', id: 'example' });
  expect(mockOpenings.done).toHaveBeenCalledWith('example');
  expect(mockOpenings.sent).not.toHaveBeenCalled();
  view.unmount();
});

it('quarantines demo operations, exits to native setup and never includes samples alongside a real connection', () => {
  mockDemo = true;
  const { view, load, hello, post, redraw } = mount();
  load();
  hello();
  expect(mockMessages).toHaveLength(0);
  mockServices.connections.initialized = true;
  redraw();
  hello();
  expect(mockMessages[0]).toMatchObject({ t: 'boot', prefs: { demo: '1' }, access: { full: true }, sources: [] });
  post({ t: 'open', url: 'https://example.org' });
  post({ t: 'keep/draft', key: 'new', draft: { text: 'fiction' } });
  post({ t: 'source', source: 'real', name: 'list', ask: '1', params: {} });
  expect(mockServices.openExternalUrl).not.toHaveBeenCalled();
  expect(mockSources.receive).not.toHaveBeenCalled();
  expect(mockNative.receive).not.toHaveBeenCalled();
  expect(JSON.stringify([...mockDisk])).not.toContain('fiction');
  post({ t: 'page', page: { name: 'connect' } });
  expect(mockServices.rootNavigationRef.reset).toHaveBeenCalledWith(expect.objectContaining({
    routes: [{ name: 'Onboarding', params: { presentation: 'root' } }],
  }));
  view.unmount();
  mockMessages.length = 0;
  mockServices.connections.connections = [{ id: 'real', backendKind: 'codex' }];
  const next = mount();
  next.load();
  next.hello();
  expect(mockMessages[0]).toMatchObject({ t: 'boot', prefs: {} });
  next.view.unmount();
});

it('recovers from a lost process with a different run and gives way after two silent starts', () => {
  mockServices.connections = { initialized: true, connections: [{ id: 'one', backendKind: 'codex' }], roster: [] };
  const { view, load, hello, props, hasPage } = mount();
  load();
  hello();
  const original = mockMessages[0].run;
  act(() => props().onRenderProcessGone());
  load();
  hello();
  expect(mockMessages.filter(m => m.t === 'boot').at(-1)?.run).not.toBe(original);
  expect(mockSources.reset).toHaveBeenCalledTimes(1);
  act(() => { jest.advanceTimersByTime(8_001); });
  expect(hasPage()).toBe(true);
  act(() => { jest.advanceTimersByTime(8_001); });
  expect(hasPage()).toBe(false);
  // Its connections are still on the phone, so the native list has them.
  expect(shell()?.face).toBe('list');
  view.unmount();
});

it('leaves scrolling to the inner page on iOS so WebKit cannot pan the whole workspace', () => {
  const previous = Platform.OS;
  try {
    Object.assign(Platform, { OS: 'ios' });
    const { props } = mount();
    expect(props().scrollEnabled).toBe(false);
  } finally {
    Object.assign(Platform, { OS: previous });
  }
});

it('offers another try when nothing but the page could show the linked computers', () => {
  mockServices.connections.initialized = true;
  mockLinks = [link];
  const { view, hasPage } = mount();
  wait(8_001);
  wait(8_001);
  expect(hasPage()).toBe(false);
  expect(view.toJSON()).toEqual(expect.objectContaining({ children: expect.anything() }));
  expect(JSON.stringify(view.toJSON())).toContain('failure');
  expect(shell()?.face).toBe('chats');
});
});

describe('with an assistant', () => {
  beforeEach(() => {
    remember('home', 2);
    mockServices.connections = { initialized: true, connections: [{ id: 'one', backendKind: 'openclaw', label: 'Desk' }], roster: [] };
  });

  it('never makes a page when there is nothing for it to show', () => {
    const { hasPage } = mount();
    expect(mockReveal).toHaveBeenCalled();
    expect(shell()).toMatchObject({ face: 'home', isNew: false, open: false });
    expect(shell()?.home.computers).toBeUndefined();
    wait(60_000);
    expect(hasPage()).toBe(false);
  });

  it('makes the page once the home has come to rest, covered and without the assistants', () => {
    mockServices.connections.connections.push({ id: 'two', backendKind: 'codex', label: 'Desk' });
    const { hasPage, load, hello, post, redraw } = mount();
    expect(hasPage()).toBe(false);
    expect(shell()?.home.computers).toMatchObject({ agents: ['codex'], waiting: 2 });
    wait(1_001);
    expect(hasPage()).toBe(true);
    load();
    hello();
    expect(mockMessages[0]).toMatchObject({ t: 'boot', nested: true, native: [] });
    expect(mockMessages).toContainEqual(expect.objectContaining({ t: 'cover', on: true }));
    post({ t: 'badge', n: 5 });
    expect(shell()?.home.computers?.waiting).toBe(5);
    expect(mockBack).toBeUndefined();

    mockOpen = true;
    redraw();
    expect(mockMessages.at(-1)).toMatchObject({ t: 'cover', on: false });
    expect(mockBack?.()).toBe(true);
    expect(mockLayer.leave).toHaveBeenCalledTimes(1);
    post({ t: 'nav', view: 'conv', depth: 1, modal: false });
    expect(mockBack?.()).toBe(true);
    expect(mockMessages.at(-1)?.t).toBe('back');
    expect(mockLayer.leave).toHaveBeenCalledTimes(1);
    post({ t: 'leave' });
    expect(mockLayer.leave).toHaveBeenCalledTimes(2);
  });

  it('makes it at once when a notification or an invitation needs it', () => {
    mockLinks = [link];
    mockWantsPage = true;
    const { hasPage } = mount();
    expect(hasPage()).toBe(true);
    expect(mockLayer.enter).toHaveBeenCalledTimes(1);
  });

  it('starts with the conversation of a notification, and never draws the home first', () => {
    mockLinks = [link];
    mockWantsPage = true;
    mockOpenings.first = { do: 'conv', key: 'one' };
    mockOpenings.claim.mockReturnValue(mockOpenings.first);
    mockServices.activeRouteName = null;
    const { hello, load, post, redraw, view } = mount();
    expect(mockLayer.enter).toHaveBeenCalledWith(true);
    mockOpen = true;
    redraw();
    expect(mockReveal).not.toHaveBeenCalled();
    load();
    hello();
    expect(mockMessages[0]).toMatchObject({ t: 'boot', open: { do: 'conv', key: 'one' } });
    expect(view.queryAllByTestId('opening')).toHaveLength(1);
    post({ t: 'painted', what: 'kept' });
    expect(view.queryAllByTestId('opening')).toHaveLength(0);
    // The native screens can come up on another one than the home.
    mockServices.activeRouteName = 'Settings';
    redraw();
    expect(mockServices.rootNavigationRef.navigate).toHaveBeenCalledWith('Roster');
    expect(mockLayer.enter).toHaveBeenCalledTimes(1);
  });

  it('holds the splash until it is known what a notification opens, and for a native page to arrive', () => {
    mockTaken = false;
    const { redraw, view } = mount();
    const holds = () => view.queryAllByTestId('opening').length > 0;
    expect(holds()).toBe(true);
    expect(mockReveal).not.toHaveBeenCalled();
    mockTaken = true;
    mockOpenings.first = { do: 'conv', key: 'one' };
    redraw();
    expect(holds()).toBe(true);
    mockOpenings.first = undefined;
    mockServices.activeRouteName = 'Thread';
    redraw();
    expect(holds()).toBe(true);
    wait(400);
    expect(holds()).toBe(false);
    expect(mockReveal).toHaveBeenCalled();
  });

  it('does not hold the splash for ever', () => {
    mockOpenings.first = { do: 'conv', key: 'one' };
    const { view } = mount();
    wait(1_500);
    expect(view.queryAllByTestId('opening')).toHaveLength(0);
    expect(mockReveal).toHaveBeenCalled();
  });

  it('keeps the home when the page cannot start, and says so only where it is missed', () => {
    mockLinks = [link];
    const { hasPage } = mount();
    wait(1_001);
    wait(8_001);
    wait(8_001);
    expect(hasPage()).toBe(false);
    expect(shell()?.face).toBe('home');
    expect(mockAlert).not.toHaveBeenCalled();
    act(() => shell()?.home.onOpenComputers());
    expect(mockAlert).toHaveBeenCalledTimes(1);
    expect(mockLayer.enter).not.toHaveBeenCalled();
    // It has been given another try meanwhile.
    expect(hasPage()).toBe(true);
    act(() => shell()?.home.onOpenComputers());
    expect(mockLayer.enter).toHaveBeenCalledTimes(1);
  });

  it('shows the same home on a phone that cannot run the page', () => {
    mockLinks = [link];
    const { hasPage } = mount(null);
    wait(10_000);
    expect(hasPage()).toBe(false);
    expect(shell()).toMatchObject({ face: 'home' });
    expect(shell()?.home.computers).toBeUndefined();
  });
});

it('shows a new user how to pair and nothing of the page', () => {
  mockServices.connections.initialized = true;
  const { hasPage } = mount();
  expect(shell()).toMatchObject({ isNew: true });
  expect(mockReveal).toHaveBeenCalled();
  wait(10_000);
  expect(hasPage()).toBe(false);
});
