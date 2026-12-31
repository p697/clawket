import { useCallback, useMemo, useState } from 'react';
import { Easing, useReducedMotion, useSharedValue, withTiming, type SharedValue } from 'react-native-reanimated';

import { Motion } from '../theme/tokens';

export interface Layer {
  /** The chats of the computers lie open, or are on their way. */
  open: boolean;
  /** 0: the home covers them. 1: it is out of the way. */
  progress: SharedValue<number>;
  reduceMotion: boolean;
  enter: () => void;
  leave: () => void;
  /** Something else covers both at this moment. */
  drop: () => void;
}

/**
 * The page lies still beneath the native stack, because a WebView cannot be moved into a route without loading
 * again. So the home moves, not the page.
 */
export function useLayer(): Layer {
  const [open, setOpen] = useState(false);
  const reduceMotion = useReducedMotion();
  const progress = useSharedValue(0);
  const move = useCallback((on: boolean) => {
    setOpen(on);
    progress.value = withTiming(on ? 1 : 0, {
      duration: reduceMotion ? Motion.duration.normal : Motion.duration.slow, easing: Easing.out(Easing.cubic),
    });
  }, [progress, reduceMotion]);
  const enter = useCallback(() => move(true), [move]);
  const leave = useCallback(() => move(false), [move]);
  const drop = useCallback(() => {
    setOpen(false);
    progress.value = 0;
  }, [progress]);
  return useMemo(() => ({ open, progress, reduceMotion, enter, leave, drop }), [open, progress, reduceMotion, enter, leave, drop]);
}
