import React from 'react';
import { act, render } from '@testing-library/react-native';
import { withTiming } from 'react-native-reanimated';
import { triggerSelectionHaptic } from '../../../services/haptics';
import type { UiMessage } from '../../../types/chat';
import { SwipeReply } from './SwipeReply';

let mockPan: Record<string, any>;
let mockReduce = false;
let mockWidth = 390;
jest.mock('react-native', () => ({
  useWindowDimensions: () => ({ width: mockWidth }),
  I18nManager: { isRTL: false }, Platform: { OS: 'ios' }, StyleSheet: { create: (v: unknown) => v },
}));
jest.mock('react-native-gesture-handler', () => ({
  GestureDetector: ({ children }: any) => children,
  Gesture: { Pan: () => {
    const handlers: Record<string, any> = {};
    const chain: Record<string, Function> = {};
    mockPan = handlers;
    for (const key of ['enabled', 'maxPointers', 'hitSlop', 'activeOffsetX', 'failOffsetX', 'failOffsetY',
      'onBegin', 'onStart', 'onUpdate', 'onEnd', 'onFinalize']) {
      chain[key] = (v: unknown) => { handlers[key] = v; return chain; };
    }
    return chain;
  } },
}));
jest.mock('react-native-reanimated', () => {
  const R = require('react');
  return {
    __esModule: true, default: { View: (props: any) => R.createElement('View', props) },
    Easing: { out: (v: unknown) => v, cubic: (n: number) => n ** 3 },
    runOnJS: (method: Function) => method,
    cancelAnimation: jest.fn(), useReducedMotion: () => mockReduce,
    useSharedValue: (value: unknown) => R.useRef({ value }).current,
    useAnimatedStyle: (factory: () => unknown) => factory(),
    withTiming: jest.fn((v: unknown) => v),
  };
});
jest.mock('lucide-react-native', () => ({ Reply: () => null }));
jest.mock('../../../services/haptics', () => ({ triggerSelectionHaptic: jest.fn() }));
jest.mock('../../../theme', () => ({ useAppTheme: () => ({ theme: { colors: {} } }) }));

const message: UiMessage = { role: 'assistant', id: 'a', text: 'The museum is closed on Wednesdays.' };
const event = (x: number, y = 0, pointers = 1) => ({ translationX: x, translationY: y, numberOfPointers: pointers });
const component = (onReply?: (message: UiMessage) => void, item = message) =>
  <SwipeReply onReply={onReply} message={item}>{null}</SwipeReply>;

beforeEach(() => {
  jest.clearAllMocks();
  mockReduce = false;
  mockWidth = 390;
});

it('leaves both screen edges, back and vertical motion alone and commits once on release', () => {
  const onReply = jest.fn();
  const view = render(component(onReply));
  expect(mockPan).toMatchObject({ enabled: true, maxPointers: 1, hitSlop: { left: -24, right: -24 },
    activeOffsetX: -15, failOffsetX: 10, failOffsetY: [-10, 10] });
  act(() => {
    mockPan.onBegin();
    mockPan.onStart();
    mockPan.onUpdate(event(-60));
    mockPan.onUpdate(event(-80));
    mockPan.onUpdate(event(-45));
    mockPan.onUpdate(event(-72));
  });
  expect(triggerSelectionHaptic).toHaveBeenCalledTimes(1);
  expect(onReply).not.toHaveBeenCalled();
  act(() => { mockPan.onEnd(event(-68), true); mockPan.onFinalize(); });
  expect(onReply).toHaveBeenCalledTimes(1);
  expect(onReply).toHaveBeenCalledWith(message);
  expect(withTiming).toHaveBeenCalledTimes(1);
  view.unmount();
});

it.each([[event(-12), true], [event(-71, 57), true], [event(-81, 0, 2), true], [event(-81), false]] as const)(
  'does not quote on return, diagonal motion or cancellation %p', (end, success) => {
    const onReply = jest.fn();
    const view = render(component(onReply));
    act(() => {
      mockPan.onBegin();
      mockPan.onStart();
      mockPan.onUpdate(event(-80));
      mockPan.onEnd(end, success);
      mockPan.onFinalize();
    });
    expect(onReply).not.toHaveBeenCalled();
    view.unmount();
  });

it('dims the arrow again when drifting out of the reply zone, even beyond the horizontal threshold', () => {
  const onReply = jest.fn();
  const view = render(component(onReply));
  const drag = (x: number, y: number) => {
    act(() => mockPan.onUpdate(event(x, y)));
    view.rerender(component(onReply));
    return Object.assign({}, ...view.getByTestId('reply-swipe-hint').props.style).opacity;
  };
  act(() => { mockPan.onBegin(); mockPan.onStart(); });
  expect(drag(-41, 0)).toBeLessThan(0.6);
  expect(drag(-80, 0)).toBe(1);
  expect(drag(-80, 48)).toBe(0.6);
  act(() => { mockPan.onEnd(event(-80, 48), true); mockPan.onFinalize(); });
  expect(onReply).not.toHaveBeenCalled();
  view.unmount();
});

it('discards an old release on cell recycling, editor replacement and unmount', () => {
  const before = jest.fn(), after = jest.fn();
  const view = render(component(before));
  const start = () => act(() => { mockPan.onBegin(); mockPan.onStart(); mockPan.onUpdate(event(-85)); });
  const end = () => act(() => { mockPan.onEnd(event(-85), true); mockPan.onFinalize(); });
  start();
  mockWidth = 760;
  view.rerender(component(before));
  end();
  start();
  view.rerender(component(before, { ...message, id: 'b' }));
  end();
  start();
  view.rerender(component(after, { ...message, id: 'b' }));
  end();
  start();
  view.unmount();
  end();
  expect(before).not.toHaveBeenCalled();
  expect(after).not.toHaveBeenCalled();
});

it('respects disabled editors and reduced motion without losing the shortcut', () => {
  const onReply = jest.fn();
  mockReduce = true;
  const view = render(component());
  expect(mockPan.enabled).toBe(false);
  view.rerender(component(onReply));
  expect(mockPan.enabled).toBe(true);
  const outgoing = { ...message, id: 'sent', role: 'user' as const };
  view.rerender(component(onReply, outgoing));
  const hint = view.getByTestId('reply-swipe-hint');
  expect(Object.assign({}, ...hint.props.style)).toMatchObject({ end: 0, width: 16, height: 16 });
  expect(hint.props.pointerEvents).toBe('none');
  act(() => {
    mockPan.onBegin(); mockPan.onStart(); mockPan.onUpdate(event(-63));
    mockPan.onEnd(event(-63), true); mockPan.onFinalize();
  });
  expect(onReply).toHaveBeenCalledWith(outgoing);
  expect(withTiming).not.toHaveBeenCalled();
  view.unmount();
});
