import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Easing, useReducedMotion, useSharedValue, withTiming, type SharedValue } from 'react-native-reanimated';

import { Motion } from '../theme/tokens';

/** The first drawing of the home, during which its place may not have reached it yet. */
const PLACING_MS = 500;

export interface Layer {
  /** The chats of the computers lie open, or are on their way. */
  open: boolean;
  /** 0: the home covers them. 1: it is out of the way. */
  progress: SharedValue<number>;
  /** It was opened without a movement. The home stays unseen until its place has reached the screen. */
  placed: boolean;
  reduceMotion: boolean;
  /** `now`: nothing has been on screen yet, so there is nothing to move. */
  enter: (now?: boolean) => void;
  leave: () => void;
  /** To where it was last sent, after a pull that was cut short. */
  settle: () => void;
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
  const target = useRef(false);
  const [placed, setPlaced] = useState(false);
  useEffect(() => {
    if (!placed) return;
    const timer = setTimeout(() => setPlaced(false), PLACING_MS);
    return () => clearTimeout(timer);
  }, [placed]);
  const move = useCallback((on: boolean, now = false) => {
    target.current = on;
    setOpen(on);
    setPlaced(now);
    if (now) {
      progress.value = on ? 1 : 0;
      return;
    }
    progress.value = withTiming(on ? 1 : 0, {
      duration: reduceMotion ? Motion.duration.normal : Motion.duration.slow, easing: Easing.out(Easing.cubic),
    });
  }, [progress, reduceMotion]);
  const enter = useCallback((now?: boolean) => move(true, now), [move]);
  const leave = useCallback(() => move(false), [move]);
  const settle = useCallback(() => move(target.current), [move]);
  const drop = useCallback(() => {
    target.current = false;
    setOpen(false);
    setPlaced(false);
    progress.value = 0;
  }, [progress]);
  return useMemo(() => ({ open, placed, progress, reduceMotion, enter, leave, settle, drop }),
    [open, placed, progress, reduceMotion, enter, leave, settle, drop]);
}
