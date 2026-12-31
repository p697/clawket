import { act, renderHook } from '@testing-library/react-native';

import { useLayer } from './layer';

jest.mock('react-native-reanimated', () => ({
  Easing: { out: () => undefined, cubic: undefined }, useReducedMotion: () => false, withTiming: (to: number) => to,
  useSharedValue: (value: number) => (require('react') as typeof import('react')).useRef({ value }).current,
}));

test('a pull that is cut short goes on to where the layer was last sent', () => {
  const { result } = renderHook(() => useLayer());
  const settlesAt = (open: boolean) => {
    result.current.progress.value = 0.4;
    act(() => result.current.settle());
    expect(result.current.open).toBe(open);
    expect(result.current.progress.value).toBe(open ? 1 : 0);
  };
  act(() => result.current.enter());
  settlesAt(true);
  act(() => result.current.leave());
  settlesAt(false);
  act(() => result.current.enter());
  act(() => result.current.drop());
  settlesAt(false);
});
