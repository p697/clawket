import React from 'react';
import { act, render } from '@testing-library/react-native';
import type { Down, LinkRef } from '@clawket/inbox';
import { NewApp } from './NewApp';
import { PageStore } from './kept';

let mockLinks: LinkRef[] | undefined;
const mockOpenings = {
  page: jest.fn(), detach: jest.fn(), setLinks: jest.fn(), done: jest.fn(), sent: jest.fn(),
};
const mockServices = {
  openings: mockOpenings,
  activeRouteName: 'Roster', navigationReady: true, classic: {}, permissionsLoading: false,
  rootNavigationRef: { reset: jest.fn() }, openExternalUrl: jest.fn(),
  connections: { initialized: false, connections: [] as { id: string }[], roster: [] },
};
const mockSources = {
  sources: [] as { id: string; kind: string }[], receive: jest.fn(), reset: jest.fn(),
  access: { full: false, canAdd: true, rules: [] },
};
const mockNative = { receive: jest.fn(), reset: jest.fn(), can: {} };
const mockStore = jest.fn(() => new PageStore({ read: () => null, write: jest.fn() }));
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
jest.mock('../app/ClassicApp', () => ({ PhoneNavigator: () => null }));
jest.mock('../app/services-context', () => ({ useAppServices: () => mockServices }));
jest.mock('../app/launch-loading', () => ({ LaunchLoading: () => require('react').createElement('View', { testID: 'opening' }) }));
jest.mock('../config/public', () => ({ isClientDemoEnabled: () => mockDemo }));
jest.mock('./media', () => ({ importShare: jest.fn() }));
jest.mock('./source-host', () => ({ useSourceHost: () => mockSources }));
jest.mock('../services/incoming-share', () => ({ IncomingShareStore: { remove: jest.fn() } }));
jest.mock('./notices', () => ({ useNotices: () => ({ can: {}, receive: jest.fn(), reset: jest.fn() }) }));
jest.mock('./voice', () => ({ useVoiceActions: () => ({ can: {}, receive: jest.fn(), reset: jest.fn() }) }));
jest.mock('./native-actions', () => ({ useNativeActions: () => mockNative }));
jest.mock('./system-actions', () => ({ answer: jest.fn() }));
jest.mock('./page-disk', () => ({ pageStore: () => mockStore() }));
jest.mock('../link/use-upgrade', () => ({ useUpgrade: () => () => false }));
jest.mock('../link/use-links', () => ({ useLinks: () => ({ links: mockLinks, receive: () => false }) }));
jest.mock('./drafts', () => ({ Drafts: class { stop() {} async restore() {} } }));
jest.mock('./environment', () => ({
  useEnvironment: () => ({ active: true, values: { online: false, language: 'zh-Hans' } }),
}));

const root = 'file:///android_asset/client/';
const page = { root, uri: root + 'index.html' };
function mount() {
  const fallback = jest.fn();
  const build = () => <NewApp page={page} fallback={fallback} />;
  const view = render(build());
  const props = () => view.UNSAFE_getByType('WebView' as never).props;
  const load = () => act(() => props().onLoadStart({ nativeEvent: { url: page.uri } }));
  const post = (fields: object) => {
    const run = [...mockMessages].reverse().find(m => m.t === 'boot')?.run ?? '';
    act(() => props().onMessage({ nativeEvent: { url: 'null', data: JSON.stringify({ v: 1, run, ...fields }) } }));
  };
  const hello = () => post({ t: 'hello', ui: '4.0.0', run: '' });
  return { view, props, load, post, hello, fallback, redraw: () => view.rerender(build()) };
}
beforeEach(() => {
  Object.assign(globalThis, { __DEV__: false });
  mockMessages.length = 0;
  mockServices.activeRouteName = 'Roster';
  mockServices.connections = { initialized: false, connections: [], roster: [] };
  mockSources.sources = [];
  mockDemo = false;
  mockLinks = [];
  jest.clearAllMocks();
  jest.useFakeTimers();
});
afterEach(() => { jest.useRealTimers(); });

it('boots without waiting for a registry, then overlays native pages and handles Android back in the right order', () => {
  const { view, props, load, hello, post, redraw } = mount();
  expect(props()).toMatchObject({
    allowFileAccess: false, allowFileAccessFromFileURLs: false, setSupportMultipleWindows: false, mixedContentMode: 'never',
    allowUniversalAccessFromFileURLs: false, domStorageEnabled: false, scrollEnabled: true, textZoom: 100, decelerationRate: 0.998,
  });
  expect(props().onShouldStartLoadWithRequest({ url: 'https://example.org' })).toBe(false);
  expect(props().onShouldStartLoadWithRequest({ url: page.uri })).toBe(true);
  load();
  hello();
  expect(mockMessages[0]).toMatchObject({ t: 'boot', prefs: {}, sources: [] });
  expect(view.getByTestId('opening')).toBeTruthy();
  post({ t: 'painted', what: 'start' });
  expect(view.queryByTestId('opening')).toBeNull();
  mockServices.connections = { initialized: true, connections: [{ id: 'one' }], roster: [] };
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
  mockLinks = [{ id: 'l1234567812345678', room: 'example', name: 'Home', pub: 'test', key: 'phone', near: [], invited: 'example.org', relay: 'example.org' }];
  redraw();
  hello();
  expect(mockMessages[0]).toMatchObject({ t: 'boot', links: mockLinks });
  expect(mockServices.rootNavigationRef.reset).not.toHaveBeenCalled();
  expect(mockOpenings.setLinks).toHaveBeenCalledWith(mockLinks, expect.any(Function));
  post({ t: 'painted', what: 'live' });
  expect(mockOpenings.page).toHaveBeenLastCalledWith(expect.any(Function), true, true);
  post({ t: 'nav', view: 'home', depth: 0, modal: true });
  expect(mockOpenings.page).toHaveBeenLastCalledWith(expect.any(Function), false, false);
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
  expect(mockStore).not.toHaveBeenCalled();
  post({ t: 'page', page: { name: 'connect' } });
  expect(mockServices.rootNavigationRef.reset).toHaveBeenCalledWith(expect.objectContaining({
    routes: [{ name: 'Onboarding', params: { presentation: 'root' } }],
  }));
  view.unmount();
  mockMessages.length = 0;
  mockServices.connections.connections = [{ id: 'real' }];
  const next = mount();
  next.load();
  next.hello();
  expect(mockMessages[0]).toMatchObject({ t: 'boot', prefs: {} });
  expect(mockStore).toHaveBeenCalled();
  next.view.unmount();
});

it('recovers from a lost process with a different run and falls back after two silent starts', () => {
  const { view, load, hello, props, fallback } = mount();
  load();
  hello();
  const original = mockMessages[0].run;
  act(() => props().onRenderProcessGone());
  load();
  hello();
  expect(mockMessages.filter(m => m.t === 'boot').at(-1)?.run).not.toBe(original);
  expect(mockSources.reset).toHaveBeenCalledTimes(1);
  act(() => { jest.advanceTimersByTime(8_001); });
  expect(fallback).not.toHaveBeenCalled();
  act(() => { jest.advanceTimersByTime(8_001); });
  expect(fallback).toHaveBeenCalledTimes(1);
  view.unmount();
});
