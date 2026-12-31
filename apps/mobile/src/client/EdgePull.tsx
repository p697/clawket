import React, { useEffect } from 'react';
import { I18nManager, StyleSheet, useWindowDimensions, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { runOnJS } from 'react-native-reanimated';

import { Space } from '../theme/tokens';
import type { Layer } from './layer';

const FLING = 500;

/** Pulls the home back from the edge, as the system does for its own pages. */
export function EdgePull({ layer }: { layer: Layer }): React.JSX.Element {
  const { width } = useWindowDimensions();
  const { enter, leave, progress, settle } = layer;
  // The page can open something over itself in the middle of a pull. Its end is then never heard.
  useEffect(() => settle, [settle]);
  const side = I18nManager.isRTL ? -1 : 1;
  const pull = Gesture.Pan()
    .activeOffsetX(side * Space.sm)
    .failOffsetY([-Space.md, Space.md])
    .onUpdate(({ translationX }) => {
      progress.value = Math.min(1, Math.max(0, 1 - (side * translationX) / width));
    })
    .onEnd(({ translationX, velocityX }) => {
      const isBack = side * velocityX > FLING || (side * translationX > width / 3 && side * velocityX > -FLING);
      runOnJS(isBack ? leave : enter)();
    });
  return <GestureDetector gesture={pull}><View testID="home-pull" style={styles.edge} /></GestureDetector>;
}

const styles = StyleSheet.create({
  edge: { position: 'absolute', top: 0, bottom: 0, start: 0, width: Space.lg },
});
