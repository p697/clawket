import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import { Text, StyleSheet } from 'react-native';
import { UserMessageDisclosureProvider, UserMessageText } from './UserMessageText';
import { ControlSize } from '../../theme/tokens';

jest.mock('react-native', () => {
  const ReactRuntime = require('react');
  const flatten = (style: any): any => Array.isArray(style) ? Object.assign({}, ...style.map(flatten)) : style ?? {};
  const host = (name: string) => ({ children, style, ...props }: any) => ReactRuntime.createElement(name,
    { ...props, style: typeof style === 'function' ? style({ pressed: false }) : style }, children);
  return {
    Platform: { OS: 'ios', select: (options: any) => options.ios ?? options.default },
    Text: host('Text'), View: host('View'), Pressable: host('Pressable'),
    StyleSheet: { create: (styles: any) => styles, flatten },
  };
});
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('lucide-react-native', () => ({ ChevronDown: () => null, ChevronUp: () => null, ArrowUpLeft: () => null, ArrowUpRight: () => null }));

const defaults = { id: 'prompt', text: '完整用户消息 '.repeat(100), width: 260, fontSize: 17, fontScale: 1, color: 'white', textStyle: { fontSize: 17, lineHeight: 24 } };
const props = () => ({ ...defaults, meta: <Text testID="meta">12:30</Text>, metaSpacer: <Text testID="spacer"> </Text> });
function measure(view: ReturnType<typeof render>, count: number, id = 'prompt') {
  fireEvent(view.getByTestId(`user-message-measure-${id}`, { includeHiddenElements: true }), 'textLayout', { nativeEvent: { lines: Array.from({ length: count }, () => ({ text: 'wrapped line' })) } });
}
function press(view: ReturnType<typeof render>, id = 'prompt') {
  const stopPropagation = jest.fn();
  fireEvent.press(view.getByTestId(`user-message-toggle-${id}`), { stopPropagation });
  expect(stopPropagation).toHaveBeenCalledTimes(1);
}

it.each([1, 5, 6])('keeps %i visual lines fully readable with the original inline metadata', count => {
  const view = render(<UserMessageText {...props()} />);
  measure(view, count);
  expect(view.queryByTestId('user-message-toggle-prompt')).toBeNull();
  // A sixth body line may need a seventh line for the inline clock spacer.
  expect(view.getByTestId('user-message-text-prompt').props.numberOfLines).toBeUndefined();
  expect(view.getByTestId('spacer')).toBeTruthy();
  expect(view.getByTestId('meta')).toBeTruthy();
});

it('caps the first frame and uses native overflow for wrapped text, with metadata outside the ellipsis', () => {
  const view = render(<UserMessageText {...props()} />);
  expect(view.getByTestId('user-message-text-prompt').props.numberOfLines).toBe(6);
  const measurement = view.getByTestId('user-message-measure-prompt', { includeHiddenElements: true });
  expect(measurement.props.numberOfLines).toBe(7);
  expect(measurement.props.accessible).toBe(false);
  expect(measurement.props.importantForAccessibility).toBe('no-hide-descendants');
  const repeatMeasurement = measurement.props.onTextLayout;
  measure(view, 7);
  expect(view.queryByTestId('user-message-measure-prompt', { includeHiddenElements: true })).toBeNull();
  expect(view.queryByTestId('spacer')).toBeNull();
  expect(view.getByTestId('user-message-text-prompt').props.children).toContain(defaults.text);
  const toggle = view.getByTestId('user-message-toggle-prompt');
  expect(toggle.props.accessibilityState.expanded).toBe(false);
  expect(StyleSheet.flatten(toggle.props.style).minHeight).toBe(ControlSize.floatingButton);
  expect(view.getByTestId('meta')).toBeTruthy();
  press(view);
  expect(view.getByTestId('user-message-text-prompt').props.numberOfLines).toBeUndefined();
  expect(view.getByTestId('user-message-toggle-prompt').props.accessibilityLabel).toBe('Collapse message');
  act(() => repeatMeasurement({ nativeEvent: { lines: new Array(7).fill({}) } }));
  expect(view.getByTestId('user-message-text-prompt').props.numberOfLines).toBeUndefined();
  press(view);
  expect(view.getByTestId('user-message-text-prompt').props.numberOfLines).toBe(6);
});

it('keeps a quote readable and measurable while separating tap, hold, selection and stale taps', () => {
  const text = '> North gate\n\nBefore noon?';
  const hold = jest.fn();
  const lookup = jest.fn();
  const show = (scope: string, selectable = false) => (
    <UserMessageDisclosureProvider scope={scope} onToggle={jest.fn()} onFindQuote={lookup}>
      <UserMessageText {...props()} text={text} selectable={selectable} onLongPress={hold}
        longPressDelay={220} allowQuoteLookup />
    </UserMessageDisclosureProvider>
  );
  const view = render(show('one'));
  const probeWidth = () => StyleSheet.flatten(view.getByTestId('user-message-quote-measure-prompt',
    { includeHiddenElements: true }).props.style).width;
  const original = probeWidth();
  const button = view.getByTestId('user-message-lookup-prompt');
  expect(button.props.accessibilityLabel).toBe('North gate');
  expect(button.props.accessibilityHint).toBe('Find quote in earlier messages');
  expect(button.props.delayLongPress).toBe(220);
  const stale = button.props.onPress;
  fireEvent(button, 'longPress');
  expect(hold).toHaveBeenCalledTimes(1);
  expect(lookup).not.toHaveBeenCalled();
  fireEvent.press(button);
  expect(lookup).toHaveBeenCalledWith('prompt', text);
  view.rerender(show('one', true));
  expect(probeWidth()).toBe(original);
  expect(view.queryByTestId('user-message-lookup-prompt')).toBeNull();
  expect(view.getByTestId('user-message-quote-prompt').props.selectable).toBe(true);
  view.rerender(show('two'));
  stale();
  expect(lookup).toHaveBeenCalledTimes(1);
});

it('shows the full question below a quoted excerpt and expands both together', () => {
  const onLongPress = jest.fn();
  const text = '来自 周末安排\n> 周五出门\n> \n> 周日回来\n\n可以多待一天吗？';
  const view = render(<UserMessageText {...props()} text={text} onLongPress={onLongPress} />);
  const cite = () => view.getByTestId('user-message-quote-prompt');
  const probe = view.getByTestId('user-message-quote-measure-prompt', { includeHiddenElements: true });
  expect(probe.props.accessible).toBe(false);
  expect(probe.props.numberOfLines).toBe(3);
  expect(StyleSheet.flatten(probe.props.style).width).toBeLessThan(defaults.width);
  expect(view.getByTestId('user-message-source-prompt').props.children).toBe('来自 周末安排');
  expect(cite().props.children).toBe('周五出门\n\n周日回来');
  expect(cite().props.numberOfLines).toBe(2);
  expect(view.getByTestId('user-message-text-prompt').props.children).toContain('可以多待一天吗？');
  measure(view, 1);
  expect(view.queryByTestId('user-message-toggle-prompt')).toBeNull();
  fireEvent(probe, 'textLayout', { nativeEvent: { lines: new Array(3).fill({}) } });
  expect(view.queryByTestId('spacer')).toBeNull();
  expect(view.getByTestId('meta')).toBeTruthy();
  press(view);
  expect(cite().props.numberOfLines).toBeUndefined();
  expect(view.getByTestId('user-message-text-prompt').props.numberOfLines).toBeUndefined();
  fireEvent(cite(), 'accessibilityAction', { nativeEvent: { actionName: 'longpress' } });
  expect(onLongPress).toHaveBeenCalledTimes(1);
  press(view);
  expect(cite().props.numberOfLines).toBe(2);
});

it('waits for both probes in either order and rejects late results for a previous quote', () => {
  const view = render(<UserMessageText {...props()} text={'> Departure at nine\n\n10?'} />);
  const probe = () => view.getByTestId('user-message-quote-measure-prompt', { includeHiddenElements: true });
  const stale = probe().props.onTextLayout;
  fireEvent(probe(), 'textLayout', { nativeEvent: { lines: [{}] } });
  measure(view, 7);
  press(view);
  view.rerender(<UserMessageText {...props()} text={'> Tomorrow\n\nOK'} selectable />);
  measure(view, 1);
  act(() => stale({ nativeEvent: { lines: new Array(3).fill({}) } }));
  expect(view.queryByTestId('user-message-toggle-prompt')).toBeNull();
  fireEvent(probe(), 'textLayout', { nativeEvent: { lines: [{}] } });
  expect(view.getByTestId('spacer')).toBeTruthy();
  expect(view.getByTestId('user-message-quote-prompt').props.selectable).toBe(true);
  expect(view.queryByTestId('user-message-source-prompt')).toBeNull();
  expect(view.queryByTestId('user-message-toggle-prompt')).toBeNull();
});

it('retains expansion across recycling and in the lifted clone, but isolates messages and conversations', () => {
  const onToggle = jest.fn();
  const tree = (scope: string, show: boolean, clone = false) => <UserMessageDisclosureProvider scope={scope} onToggle={onToggle}>
    {show ? <UserMessageText {...props()} selectable={clone} /> : null}
    <UserMessageText {...props()} id="other" />
  </UserMessageDisclosureProvider>;
  const view = render(tree('one', true));
  measure(view, 7); measure(view, 7, 'other'); press(view);
  expect(onToggle).toHaveBeenCalledTimes(1);
  expect(view.getByTestId('user-message-text-other').props.numberOfLines).toBe(6);
  view.rerender(tree('one', false));
  view.rerender(tree('one', true, true));
  expect(view.getByTestId('user-message-text-prompt').props.numberOfLines).toBeUndefined();
  expect(view.getByTestId('user-message-text-prompt').props.selectable).toBe(true);
  expect(view.getByTestId('user-message-toggle-prompt').props.disabled).toBe(true);
  view.rerender(tree('two', true));
  measure(view, 7);
  expect(view.getByTestId('user-message-toggle-prompt').props.accessibilityState.expanded).toBe(false);
});

it('remeasures width, font size and font scale without discarding an explicit expansion', () => {
  const view = render(<UserMessageText {...props()} />);
  measure(view, 7); press(view);
  view.rerender(<UserMessageText {...props()} width={400} fontSize={20} fontScale={1.3} />);
  expect(StyleSheet.flatten(view.getByTestId('user-message-measure-prompt', { includeHiddenElements: true }).props.style).width).toBe(400);
  expect(view.getByTestId('user-message-text-prompt').props.numberOfLines).toBeUndefined();
  measure(view, 7);
  expect(view.getByTestId('user-message-text-prompt').props.numberOfLines).toBeUndefined();
  view.rerender(<UserMessageText {...props()} width={800} fontSize={20} fontScale={1.3} />);
  measure(view, 6);
  expect(view.queryByTestId('user-message-toggle-prompt')).toBeNull();
});

it('rejects stale measurements after text replacement and ignores empty native events', () => {
  const view = render(<UserMessageText {...props()} />);
  const stale = view.getByTestId('user-message-measure-prompt', { includeHiddenElements: true }).props.onTextLayout;
  measure(view, 7); press(view);
  view.rerender(<UserMessageText {...props()} text="New message" />);
  act(() => stale({ nativeEvent: { lines: new Array(7).fill({}) } }));
  measure(view, 0);
  expect(view.queryByTestId('user-message-toggle-prompt')).toBeNull();
  measure(view, 1);
  expect(view.queryByTestId('user-message-toggle-prompt')).toBeNull();
});

it('keeps long-press selection actions available on the readable text', () => {
  const onLongPress = jest.fn();
  const view = render(<UserMessageText {...props()} onLongPress={onLongPress} />);
  fireEvent(view.getByTestId('user-message-text-prompt'), 'accessibilityAction', { nativeEvent: { actionName: 'longpress' } });
  expect(onLongPress).toHaveBeenCalledTimes(1);
});

it('folds short-character multiline messages and updates only the affected row', () => {
  const otherRender = jest.fn();
  const view = render(<UserMessageDisclosureProvider scope="one" onToggle={() => {}}>
    <UserMessageText {...props()} text={'1\n2\n3\n4\n5\n6\n7'} />
    <React.Profiler id="other" onRender={otherRender}><UserMessageText {...props()} id="other" /></React.Profiler>
  </UserMessageDisclosureProvider>);
  otherRender.mockClear();
  measure(view, 7); press(view);
  expect(otherRender).not.toHaveBeenCalled();
  expect(view.getByTestId('user-message-text-prompt').props.numberOfLines).toBeUndefined();
});

it('keeps a folded message compact when opening its author or browsing without a text hit', () => {
  const find = { start: 0, end: 0, inverse: 'black', onPosition: jest.fn() };
  const view = render(<UserMessageText {...props()} find={find} />);
  measure(view, 7);
  expect(view.getByTestId('user-message-toggle-prompt').props.accessibilityState.expanded).toBe(false);
  expect(view.queryByTestId('user-message-hit')).toBeNull();
});

it('locates repeated hits inside the displayed quote and the comment despite their independent layout', () => {
  const text = '🌿 Park\r\n> First\r\n> Park walk\r\n\r\nPark again';
  const onPosition = jest.fn();
  const tree = (start: number) => <UserMessageText {...props()} text={text}
    find={{ start, end: start + 4, inverse: 'black', onPosition }} />;
  const view = render(tree(24));
  measure(view, 1);
  fireEvent(view.getByTestId('user-message-quote-measure-prompt', { includeHiddenElements: true }),
    'textLayout', { nativeEvent: { lines: [{}, {}, {}] } });
  const block = (name: string) => view.getByTestId('user-message-' + name + '-prompt');
  const layout = (name: string, y: number) => fireEvent(block(name), 'layout', { nativeEvent: { layout: { y } } });
  expect(view.getByTestId('user-message-hit').props.children).toBe('Park');
  expect(block('quote').props.numberOfLines).toBeUndefined();
  fireEvent(block('text'), 'textLayout', { nativeEvent: { lines: [{ text: 'Park again', y: 0 }] } });
  expect(onPosition).not.toHaveBeenCalled();
  layout('text', 176);
  expect(onPosition).toHaveBeenLastCalledWith(176);
  view.rerender(tree(14));
  expect(view.getByTestId('user-message-hit').props.children).toBe('Park');
  layout('quote', 32);
  fireEvent(block('quote'), 'textLayout', { nativeEvent: { lines: [{ text: 'First\n', y: 0 }, { text: 'Park', y: 20 }] } });
  expect(onPosition).toHaveBeenLastCalledWith(52);
  view.rerender(tree(3));
  expect(view.getByTestId('user-message-hit').props.children).toBe('Park');
  fireEvent(block('source'), 'textLayout', { nativeEvent: { lines: [{ text: '🌿 Park', y: 0 }] } });
  expect(onPosition).toHaveBeenLastCalledWith(0);
  press(view);
  expect(block('quote').props.numberOfLines).toBe(2);
});

it('reveals a match below the fold once, locates its actual line and still allows manual collapse', () => {
  const onPosition = jest.fn();
  const text = 'one\ntwo\nthree\nfour\nfive\nsix\n🌿 Shanghai';
  const start = text.indexOf('Shanghai');
  const find = { start, end: text.length, inverse: 'black', onPosition };
  const view = render(<UserMessageText {...props()} text={text} find={find} />);
  measure(view, 7);
  expect(view.getByTestId('user-message-toggle-prompt').props.accessibilityState.expanded).toBe(true);
  expect(view.getByTestId('user-message-hit').props.children).toBe('Shanghai');
  const lines = text.split('\n').map((value, index) => ({ text: value + '\n', y: index * 24 }));
  fireEvent(view.getByTestId('user-message-text-prompt'), 'textLayout', { nativeEvent: { lines } });
  expect(onPosition).toHaveBeenCalledWith(144);
  press(view);
  expect(view.getByTestId('user-message-toggle-prompt').props.accessibilityState.expanded).toBe(false);
  view.rerender(<UserMessageText {...props()} id="other" text={text} />);
  expect(view.queryByTestId('user-message-hit')).toBeNull();
});
