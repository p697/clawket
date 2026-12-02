import React, { createContext, useContext, useLayoutEffect, useState, type MutableRefObject } from 'react';
import { Animated, type ScrollView, type ScrollViewProps, StyleSheet, View } from 'react-native';

/** Moves the visible content by `delta` points without stopping the reader's momentum. */
export type TimelineNativeShift = (delta: number) => void;

/**
 * Present while the Thread's reading anchor owns offset compensation (FlashList
 * MVCP disabled for this list instance). The scroll view publishes its shift
 * function into this ref once its anchor view is mounted.
 */
export const TimelineScrollAnchorContext = createContext<MutableRefObject<TimelineNativeShift | null> | null>(null);

// Far below any conversation, so the native first-visible search always picks
// this view (index 0) and ignores the rows' own size changes.
const ANCHOR_ORIGIN = 1_000_000;
const ANCHOR_POSITION = { minIndexForVisible: 0 } as const;

/**
 * The Thread timeline's scroll view. A JS `scrollTo` stops a fling on both
 * platforms (iOS `setContentOffset:animated:NO`, Android `forceFinished`), so
 * the reading anchor moves an invisible child instead and lets the native
 * `maintainVisibleContentPosition` adjust the offset by the same distance,
 * which preserves momentum. This is the mechanism FlashList's own MVCP uses.
 * Without the context it renders FlashList's props unchanged.
 */
export const TimelineScrollView = React.forwardRef<ScrollView, ScrollViewProps>(function TimelineScrollView(
  { children, maintainVisibleContentPosition, ...props },
  ref,
) {
  const shiftRef = useContext(TimelineScrollAnchorContext);
  const [top, setTop] = useState(ANCHOR_ORIGIN);
  useLayoutEffect(() => {
    if (!shiftRef) return undefined;
    const shift: TimelineNativeShift = (delta) => setTop(value => value + delta);
    shiftRef.current = shift;
    return () => {
      if (shiftRef.current === shift) shiftRef.current = null;
    };
  }, [shiftRef]);
  return (
    <Animated.ScrollView
      ref={ref as React.Ref<never>}
      {...props}
      maintainVisibleContentPosition={shiftRef ? ANCHOR_POSITION : maintainVisibleContentPosition}
    >
      {shiftRef ? (
        <View testID="thread-timeline-scroll-anchor" collapsable={false} pointerEvents="none" style={[styles.anchor, { top }]} />
      ) : null}
      {children}
    </Animated.ScrollView>
  );
});

const styles = StyleSheet.create({
  anchor: { position: 'absolute', left: 0, height: 0, width: 0 },
});
