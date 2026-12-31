import React from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';
import Animated, { FadeIn, FadeOut, useReducedMotion } from 'react-native-reanimated';
import { FontSize, HitSize, IconSize, LineHeight, Motion, Radius, Space } from '../../theme/tokens';
import { ChevronRight } from '../ui/DirectionalIcon';
import { useChatSurfaces } from './ChatPresentation';

const enter = FadeIn.duration(Motion.duration.normal);
const exit = FadeOut.duration(Motion.duration.fast);

/**
 * Why the assistant is not answering, once, in the quiet voice of a date label.
 * It stands right above the composer: that is where the question comes up.
 */
export function OutageLine({ label, hint, onPress, testID }: Readonly<{
  label: string;
  hint: string;
  onPress: () => void;
  testID?: string;
}>): React.JSX.Element {
  const { service, wallpaper } = useChatSurfaces();
  const reduceMotion = useReducedMotion();
  return (
    <Animated.View entering={reduceMotion ? undefined : enter} exiting={reduceMotion ? undefined : exit} style={styles.slot}>
      <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} accessibilityHint={hint}
        accessibilityLiveRegion="polite" onPress={onPress}
        style={({ pressed }) => [styles.target, pressed ? styles.pressed : null]}>
        <Animated.View key={label} entering={reduceMotion ? undefined : enter}
          style={[styles.pill, wallpaper !== 'plain' && { backgroundColor: service.backgroundColor }]}>
          <Text style={[styles.label, { color: service.textColor }]}>{label}</Text>
          <ChevronRight size={IconSize.sm} color={service.textColor} strokeWidth={2} />
        </Animated.View>
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  slot: { alignItems: 'center', paddingHorizontal: Space.lg },
  // The words are small; the finger's target is not. The slack overlaps the region's own padding.
  target: { minHeight: HitSize.md, justifyContent: 'center', marginVertical: -Space.sm, maxWidth: '100%' },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Space.xs / 2,
    paddingVertical: Space.xs,
    paddingStart: Space.md,
    paddingEnd: Space.sm,
    borderRadius: Radius.card,
  },
  label: {
    flexShrink: 1,
    fontSize: FontSize.caption,
    lineHeight: LineHeight.caption,
    fontVariant: ['tabular-nums'],
    textAlign: 'center',
  },
  pressed: { opacity: Motion.pressedOpacity },
});
