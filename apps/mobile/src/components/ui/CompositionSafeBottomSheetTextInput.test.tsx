import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import { Platform } from 'react-native';
import { CompositionSafeBottomSheetTextInput } from './CompositionSafeBottomSheetTextInput';

const mockClear = jest.fn();
const mockSetNativeProps = jest.fn();

jest.mock('@gorhom/bottom-sheet', () => {
  const ReactRuntime = require('react');
  return {
    BottomSheetTextInput: ReactRuntime.forwardRef((
      props: Record<string, unknown>,
      ref: React.Ref<unknown>,
    ) => {
      ReactRuntime.useImperativeHandle(ref, () => ({
        clear: mockClear,
        setNativeProps: mockSetNativeProps,
      }));
      return ReactRuntime.createElement('BottomSheetTextInput', props);
    }),
  };
});

describe('CompositionSafeBottomSheetTextInput', () => {
  const originalPlatform = Platform.OS;
  let consoleErrorSpy: jest.SpyInstance;

  beforeAll(() => {
    consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation((message?: unknown) => {
      if (typeof message === 'string' && message.includes('react-test-renderer is deprecated')) return;
    });
  });

  beforeEach(() => {
    Platform.OS = 'ios';
    mockClear.mockClear();
    mockSetNativeProps.mockClear();
  });

  afterAll(() => {
    Platform.OS = originalPlatform;
    consoleErrorSpy.mockRestore();
  });

  it('keeps iOS native-owned and ignores a controlled composing echo', () => {
    const onChangeText = jest.fn();
    const view = render(
      <CompositionSafeBottomSheetTextInput
        testID="input"
        value=""
        onChangeText={onChangeText}
      />,
    );
    const input = view.getByTestId('input');
    fireEvent.changeText(input, 'pin');
    view.rerender(
      <CompositionSafeBottomSheetTextInput
        testID="input"
        value="pin"
        onChangeText={onChangeText}
      />,
    );

    expect(input.props.defaultValue).toBe('');
    expect(input.props.value).toBeUndefined();
    expect(onChangeText).toHaveBeenCalledWith('pin');
    expect(mockClear).not.toHaveBeenCalled();
    expect(mockSetNativeProps).not.toHaveBeenCalled();
  });

  it('applies external replacement and clear on iOS', () => {
    const view = render(
      <CompositionSafeBottomSheetTextInput
        testID="input"
        value=""
        onChangeText={jest.fn()}
      />,
    );
    fireEvent.changeText(view.getByTestId('input'), 'pin');
    view.rerender(
      <CompositionSafeBottomSheetTextInput testID="input" value="pin" onChangeText={jest.fn()} />,
    );
    view.rerender(
      <CompositionSafeBottomSheetTextInput testID="input" value="拼音" onChangeText={jest.fn()} />,
    );
    expect(view.getByTestId('input').props.defaultValue).toBe('拼音');
    expect(view.getByTestId('input').props.value).toBeUndefined();

    view.rerender(
      <CompositionSafeBottomSheetTextInput testID="input" value="" onChangeText={jest.fn()} />,
    );
    expect(view.getByTestId('input').props.defaultValue).toBe('');
    expect(view.getByTestId('input').props.value).toBeUndefined();
    expect(mockClear).not.toHaveBeenCalled();
    expect(mockSetNativeProps).not.toHaveBeenCalled();
  });

  it.each(['android', 'ios'] as const)('keeps rapid queue edits native on %s even if earlier echoes arrive late', platform => {
    Platform.OS = platform;
    const changed = jest.fn();
    const draft = {};
    const field = (value: string, session = draft) => <CompositionSafeBottomSheetTextInput
      testID="input" nativeEditSession={session} value={value} onChangeText={changed} />;
    const view = render(field('Bring a'));
    const input = view.getByTestId('input');
    for (const edits of [
      ['Bring a b', 'Bring a bl', 'Bring a blue c', 'Bring a blue cart.'],
      ['Bring a blue', 'Bring a', 'B', ''],
      ['dai', '带', '带一辆', '带一辆蓝色小车。'],
    ]) {
      for (const text of edits) fireEvent.changeText(input, text);
      expect(changed).toHaveBeenLastCalledWith(edits.at(-1));
      for (const text of edits) {
        view.rerender(field(text));
        expect(input.props.value).toBeUndefined();
        expect(input.props.defaultValue).toBe('Bring a');
      }
    }
    for (const text of ['Previous unconfirmed message', '带一辆蓝色小车。', '']) {
      view.rerender(field(text, {}));
      expect(view.getByTestId('input')).toBe(input);
      expect(input.props.defaultValue).toBe(text);
      expect(input.props.value).toBeUndefined();
    }
    expect(mockClear).not.toHaveBeenCalled();
    expect(mockSetNativeProps).not.toHaveBeenCalled();
  });

  it('remains controlled on Android', () => {
    Platform.OS = 'android';
    const view = render(
      <CompositionSafeBottomSheetTextInput
        testID="input"
        value="pinyin"
        onChangeText={jest.fn()}
      />,
    );
    expect(view.getByTestId('input').props.value).toBe('pinyin');
    expect(view.getByTestId('input').props.defaultValue).toBeUndefined();
  });
});

it('uses the same explicit normal tracking inside sheets', () => {
  const view = render(<CompositionSafeBottomSheetTextInput testID="tracking" value="" placeholder="搜索" />);
  expect(Object.assign({}, ...view.getByTestId('tracking').props.style.flat(Infinity)).letterSpacing).toBe(0);
  view.rerender(<CompositionSafeBottomSheetTextInput testID="tracking" value="" style={{ letterSpacing: 4 }} />);
  expect(Object.assign({}, ...view.getByTestId('tracking').props.style.flat(Infinity)).letterSpacing).toBe(4);
});
