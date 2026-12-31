import React from 'react';
import { I18nManager, StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, { useAnimatedStyle } from 'react-native-reanimated';

import type { ClientShell } from '../client/shell';

/** The home of the shell. It moves aside as one, on a tablet with both of its panes, and lets the page below through. */
export function HomeLayer({ shell: { open, placed, progress, reduceMotion }, children }: {
  shell: ClientShell;
  children: React.ReactNode;
}): React.JSX.Element {
  const { width } = useWindowDimensions();
  const away = (I18nManager.isRTL ? 1 : -1) * width;
  const style = useAnimatedStyle(() => (reduceMotion
    ? { opacity: 1 - progress.value, transform: [] }
    : { opacity: 1, transform: [{ translateX: progress.value * away }] }), [away, reduceMotion]);
  return (
    <Animated.View testID="home-layer" collapsable={false} style={[styles.layer, style]} pointerEvents={open ? 'none' : 'auto'}
      accessibilityElementsHidden={open} importantForAccessibility={open ? 'no-hide-descendants' : 'auto'}>
      <View style={[styles.layer, placed && styles.unseen]}>{children}</View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({ layer: { flex: 1 }, unseen: { opacity: 0 } });
