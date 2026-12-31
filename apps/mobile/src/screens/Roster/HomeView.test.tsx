import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';

import { homeItem, homeRow } from './home-fixture';
import type { HomeShell } from './home-model';
import { HomeView } from './HomeView';
import type { RosterViewProps } from './RosterScreen';

function mockHost(name: string) {
  const { createElement } = require('react');
  return ({ children, style, ...props }: Record<string, unknown>) => createElement(name, {
    ...props, style: typeof style === 'function' ? style({ pressed: false }) : style,
  }, children);
}
jest.mock('react-native', () => ({
  Platform: { OS: 'ios', select: (all: Record<string, unknown>) => all.ios },
  Pressable: mockHost('Pressable'), RefreshControl: mockHost('RefreshControl'), ScrollView: mockHost('ScrollView'),
  Text: mockHost('Text'), View: mockHost('View'), StyleSheet: { create: (styles: object) => styles, flatten: (style: unknown) => style },
}));
jest.mock('react-native-reanimated', () => {
  const chain = { duration: () => chain };
  return {
    __esModule: true, default: { View: mockHost('View'), Text: mockHost('Text'), createAnimatedComponent: (of: unknown) => of }, FadeIn: chain, FadeOut: chain, LinearTransition: chain,
    Easing: { out: () => undefined, cubic: undefined }, useAnimatedStyle: () => ({}), useReducedMotion: () => true, useSharedValue: (value: unknown) => ({ value }),
    withRepeat: (value: unknown) => value, withTiming: (value: unknown) => value, cancelAnimation: () => undefined,
  };
});
jest.mock('lucide-react-native', () => new Proxy({}, { get: () => () => null }));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, options?: Record<string, unknown>) => key.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(options?.[name])) }),
}));
jest.mock('../../theme', () => ({ useAppTheme: () => ({ theme: { colors: {} } }) }));
jest.mock('../../services/haptics', () => ({ triggerLightImpact: jest.fn() }));
jest.mock('../../navigation/workspace-context', () => ({ useWorkspaceLayout: () => ({}) }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) }));
jest.mock('../../components/ui/AgentAvatar', () => ({ AGENT_AVATAR_METRICS: { home: { size: 52 } }, AgentAvatar: () => null }));
jest.mock('../../components/ui/Companion', () => ({ Companion: () => null }));
jest.mock('../../components/ui/ConnectionUnavailable', () => ({ ConnectionUnavailable: () => null }));
jest.mock('../../components/ui/PlatformMark', () => ({ PlatformDisc: () => null }));
jest.mock('../../components/ui/PresenceRing', () => ({ PresenceRing: () => null }));
jest.mock('../../components/ui/SwipeableRow', () => ({
  SwipeableRow: ({ children }: { children: unknown }) => children, useSwipeableRowGroup: () => ({ closeAll: () => undefined }),
}));
jest.mock('./ago', () => ({ useHomeTime: () => (at: number | null) => at ? 'now' : '' }));
jest.mock('./RosterScreen', () => ({ RosterBanners: () => null }));

const nothing = () => undefined;
const rosterOf = (fields: Partial<RosterViewProps> = {}): RosterViewProps => ({
  state: 'ready', rows: [homeRow('a'), homeRow('b')], activeConnectionId: 'desk', onOpenAccount: nothing, onSearch: nothing, onAdd: nothing,
  onOpenRow: nothing, onOpenLockedRow: nothing, onRefresh: nothing, ...fields,
});
const homeOf = (fields: Partial<HomeShell> = {}): HomeShell => ({
  facts: new Map([['desk', { items: [] }]]), labels: new Map(), online: true, onOpenComputers: nothing, ...fields,
});
const tree = (roster?: Partial<RosterViewProps>, home?: Partial<HomeShell>) => <HomeView home={homeOf(home)} roster={rosterOf(roster)} />;

test('a tap on a question opens the conversation that asks, and coding Agents have no row', () => {
  const onOpenRow = jest.fn();
  const view = render(tree({ onOpenRow, rows: [homeRow('a'), homeRow('b'), homeRow('codex', { backendKind: 'codex' })] }, {
    facts: new Map([['desk', { items: [homeItem('b', { state: 'ask', mine: true, line: 'Which one?' }, 'agent:b:side')] }]]),
  }));
  expect(view.queryByTestId('home-row-codex')).toBeNull();
  expect(view.getByText('Which one?')).toBeTruthy();
  expect(view.getByTestId('roster-title')).toHaveTextContent('b is asking you');
  fireEvent.press(view.getByTestId('home-row-b'));
  expect(onOpenRow).toHaveBeenCalledWith(expect.objectContaining({ agentId: 'b', sessionKey: 'agent:b:side' }));
});

test('keeps the lock, the draft and the long press of the list', () => {
  const onOpenLockedRow = jest.fn(), onLongPressRow = jest.fn();
  const view = render(tree({
    onOpenLockedRow, onLongPressRow, rows: [homeRow('a', { locked: true }), homeRow('b')],
    filters: { drafts: [homeRow('b')] } as unknown as RosterViewProps['filters'],
  }));
  fireEvent.press(view.getByTestId('home-row-a'));
  expect(onOpenLockedRow).toHaveBeenCalledWith(expect.objectContaining({ agentId: 'a' }));
  fireEvent(view.getByTestId('home-row-b'), 'longPress');
  expect(onLongPressRow).toHaveBeenCalledWith(expect.objectContaining({ agentId: 'b' }));
  expect(view.getByTestId('home-row-b').props.accessibilityLabel).toContain('Draft');
  expect(view.getByTestId('home-row-a').props.accessibilityLabel).not.toContain('Draft');
});

test('the line for the computers is there only with something behind it', () => {
  const onOpenComputers = jest.fn();
  const view = render(tree());
  expect(view.queryByTestId('home-computers')).toBeNull();
  view.rerender(tree({}, { onOpenComputers, computers: { agents: ['codex'], waiting: 2, lastAt: null } }));
  expect(view.getByText('2 waiting')).toBeTruthy();
  fireEvent.press(view.getByTestId('home-computers'));
  expect(onOpenComputers).toHaveBeenCalledTimes(1);
});

test('offers one way back when every computer is away, held in place while it tries', async () => {
  let done: () => void = nothing;
  const onReconnect = jest.fn(() => new Promise<void>((resolve) => { done = resolve; }));
  const away = { facts: new Map([['desk', { items: [], down: 'away' as const }]]) };
  const view = render(tree({ onReconnect }, away));
  // Once for all of them. A screen reader still hears it on each.
  expect(view.getByText('Your computers are offline')).toBeTruthy();
  expect(view.queryByText('Computer offline')).toBeNull();
  expect(view.getByTestId('home-row-a').props.accessibilityLabel).toContain('Computer offline');
  fireEvent.press(view.getByTestId('home-reconnect'));
  expect(view.getByTestId('home-reconnect')).toBeDisabled();
  await act(async () => { done(); });
  expect(onReconnect).toHaveBeenCalledTimes(1);
  expect(view.getByTestId('home-reconnect')).toBeEnabled();
  view.rerender(tree({ onReconnect }));
  expect(view.queryByTestId('home-reconnect')).toBeNull();
});

test('with nobody to show yet it says why, and never for a coding Agent', () => {
  const failure = { rows: [], state: 'offline' as const, connectionFailure: { name: 'Mac' } as RosterViewProps['connectionFailure'] };
  const view = render(tree({ ...failure, activeConnectionId: 'codex' }, { facts: new Map([['desk', { items: [], down: 'starting' as const }]]) }));
  expect(view.getByTestId('home-loading')).toBeTruthy();
  view.rerender(tree({ ...failure, activeConnectionId: 'codex' }, { facts: new Map([['desk', { items: [], down: 'away' as const }]]) }));
  expect(view.getByText('Your computers are offline')).toBeTruthy();
  view.rerender(tree(failure));
  expect(view.queryByTestId('home-loading') ?? view.queryByTestId('home-empty')).toBeNull();
});

test('a short wait shows nothing, a longer one the shape of what is coming', () => {
  jest.useFakeTimers();
  try {
    const view = render(tree({ state: 'loading', rows: [] }));
    const opacity = () => [view.getByTestId('home-loading').props.style].flat(3).reduce((all, style) => ({ ...all, ...style }), {}).opacity;
    expect(opacity()).toBe(0);
    act(() => { jest.advanceTimersByTime(401); });
    expect(opacity()).toBe(1);
    view.rerender(tree({ state: 'empty', rows: [] }));
    expect(view.getByTestId('home-empty')).toBeTruthy();
  } finally {
    jest.useRealTimers();
  }
});

test('the cat answers for a moment and then the title comes back', () => {
  jest.useFakeTimers();
  try {
    const view = render(tree());
    expect(view.getByTestId('roster-title')).toHaveTextContent('Clawket');
    fireEvent.press(view.getByTestId('home-cat'));
    expect(view.getByTestId('roster-title')).toHaveTextContent('All good here');
    act(() => { jest.advanceTimersByTime(2_401); });
    expect(view.getByTestId('roster-title')).toHaveTextContent('Clawket');
  } finally {
    jest.useRealTimers();
  }
});
