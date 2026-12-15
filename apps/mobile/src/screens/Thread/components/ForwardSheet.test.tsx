import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import { ForwardSheet } from './ForwardSheet';
import type { ForwardTarget } from '../forwardTargets';

let mockAfterClose: () => void;
let mockClose: () => void;
jest.mock('react-native', () => {
  const React = require('react');
  const element = (name: string) => (props: any) => React.createElement(name, props);
  return { Platform: { OS: 'ios' }, Switch: 'Switch', Text: element('Text'), View: element('View'), Keyboard: { dismiss: jest.fn() },
    StyleSheet: { create: (value: unknown) => value } };
});
jest.mock('../../../theme', () => ({ useAppTheme: () => ({ theme: { colors: {} } }) }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('../../../components/ui/Sheet', () => ({ Sheet: ({ children, onClose, onAfterClose }: any) => {
  mockClose = onClose;
  mockAfterClose = onAfterClose;
  return children;
} }));
jest.mock('@gorhom/bottom-sheet', () => ({ BottomSheetFlatList: ({ data, renderItem, ListHeaderComponent, ListEmptyComponent }: any) => {
  const React = require('react');
  return React.createElement('View', {}, ListHeaderComponent, data.length ? data.map((item: ForwardTarget, index: number) =>
    React.cloneElement(renderItem({ item, index }), { key: item.identity })) : ListEmptyComponent);
} }));
jest.mock('../../../components/ui/AgentAvatar', () => ({ AgentAvatar: () => null }));
jest.mock('../../../components/ui/SettingsGroup', () => ({ SettingsRow: (props: any) => require('react').createElement('Pressable', props) }));
jest.mock('../../../components/ui/SearchInput', () => ({ SearchInput: (props: any) => require('react').createElement('TextInput', props) }));
jest.mock('../../../components/ui/CompositionSafeBottomSheetTextInput', () => ({
  CompositionSafeBottomSheetTextInput: (props: any) => require('react').createElement('TextInput', props),
}));

const targets: ForwardTarget[] = Array.from({ length: 7 }, (_, index) => ({
  identity: String(index), connectionId: 'c' + index, agentId: 'kite', sessionKey: 'main',
  name: 'Trip', description: 'Pi · Desk ' + index, backendKind: 'pi',
}));

function mount(items = targets, project?: string) {
  const done = jest.fn();
  const view = render(<ForwardSheet targets={items} initialText="Keep this. Omit this." attribution="From Atlas"
    project={project} onDone={done} />);
  return { ...view, done };
}

it('keeps edited text across a recipient search and delivers it once after dismissal', () => {
  const view = mount();
  fireEvent.changeText(view.getByTestId('forward-text'), 'Keep this.');
  fireEvent.changeText(view.getByTestId('forward-search'), 'Desk 5');
  expect(view.getByTestId('forward-text').props.value).toBe('Keep this.');
  expect(view.queryByTestId('forward-target-1')).toBeNull();
  const result = view.getByTestId('forward-target-0');
  expect(result.props.accessibilityLabel).toContain('Desk 5');
  const tap = result.props.onPress;
  act(() => { tap(); tap(); });
  expect(view.done).not.toHaveBeenCalled();
  act(() => { mockAfterClose(); mockAfterClose(); });
  expect(view.done).toHaveBeenCalledTimes(1);
  expect(view.done).toHaveBeenCalledWith({ target: targets[5], text: 'Keep this.' });
});

it('keeps the number and visible preview when narrowing the list to one chat', () => {
  const view = mount([...targets, { ...targets[0]!, identity: 'sat', titleNumber: 2, description: 'Kite #1', preview: 'Sunday 8 stalls' }]);
  fireEvent.changeText(view.getByTestId('forward-search'), 'Kite Sunday');
  const row = view.getByTestId('forward-target-0');
  expect(row.props.title).toBe('Trip');
  expect(row.props.titleSuffix).toBe('#2');
  expect(row.props.subtitle).toBe('Kite #1\nSunday 8 stalls');
  expect(row.props.accessibilityLabel).toBe('Trip #2, Kite #1, Sunday 8 stalls');
  expect(view.queryByTestId('forward-target-1')).toBeNull();
});

it('includes the reviewed project name only by explicit choice', () => {
  const view = mount(targets, 'Market');
  const toggle = view.getByTestId('forward-project');
  expect(toggle.props.value).toBe(false);
  expect(view.getByText('From Atlas')).toBeTruthy();
  fireEvent(toggle, 'valueChange', true);
  expect(view.getByText('From Atlas · Market')).toBeTruthy();
  fireEvent.press(view.getByTestId('forward-target-1'));
  act(() => mockAfterClose());
  expect(view.done).toHaveBeenCalledWith({ text: 'Keep this. Omit this.', target: targets[1], includeProject: true });
});

it('does not stage empty content or continue a dismissed or unmounted handoff', () => {
  const view = mount(targets.slice(0, 1));
  expect(view.queryByTestId('forward-search')).toBeNull();
  fireEvent.changeText(view.getByTestId('forward-text'), '   ');
  const row = view.getByTestId('forward-target-0');
  expect(row.props.disabled).toBe(true);
  act(() => { row.props.onPress(); mockClose(); mockAfterClose(); });
  expect(view.done).toHaveBeenCalledWith(undefined);
  view.unmount();
  const second = mount();
  fireEvent.press(second.getByTestId('forward-target-1'));
  second.unmount();
  act(() => mockAfterClose());
  expect(second.done).not.toHaveBeenCalled();
});

it('separates an empty inbox from a search with no matches', () => {
  const empty = mount([]);
  expect(empty.getByText('No other chats can receive messages right now.')).toBeTruthy();
  empty.unmount();
  const view = mount();
  fireEvent.changeText(view.getByTestId('forward-search'), 'No such project');
  expect(view.getByText('No results')).toBeTruthy();
});
