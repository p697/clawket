import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withDelay, withTiming } from 'react-native-reanimated';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/Button';
import { Companion } from '../../components/ui/Companion';
import { CompanionScene } from '../../components/ui/companion/CompanionScene';
import { useAppTheme } from '../../theme';
import { ControlSize, FontSize, FontWeight, LineHeight, Motion, Space } from '../../theme/tokens';
import type { OnboardingStatus } from './model';

/** How long the cat smiles before the conversation opens. */
export const CONNECTED_MOMENT_MS = 800;

/**
 * A submitted pairing owns the page until it ends. The stage waits out `Motion.loadingGrace`, so a quick
 * refusal never shows it, and fades back to an unchanged page when pairing fails. On success the same
 * cat closes its eyes in a smile and stays that way for `CONNECTED_MOMENT_MS`; nothing else celebrates.
 */
export function ConnectingStage({ status, note, onRetry }: Readonly<{
  status: OnboardingStatus;
  /** Said instead of "Connecting" when the page corrected the person's choice for them. */
  note?: string;
  onRetry?: () => void;
}>): React.JSX.Element | null {
  const { t } = useTranslation('config');
  const { theme: { colors } } = useAppTheme();
  const reducedMotion = useReducedMotion();
  const inFlight = status.kind === 'connecting' || status.kind === 'offline';
  const connected = status.kind === 'connecting' && status.phase === 'ready';
  // Once the new connection has dropped, its automatic retries keep that label, so it never flickers.
  const offlineRef = useRef(status.kind === 'offline');
  const wasInFlight = useRef(inFlight);
  if (inFlight && !wasInFlight.current) offlineRef.current = false;
  if (status.kind === 'offline') offlineRef.current = true;
  wasInFlight.current = inFlight;
  const offline = offlineRef.current && !connected;

  const [mounted, setMounted] = useState(inFlight);
  const shown = useRef(inFlight);
  // A page opened by a tapped link starts on the stage instead of flashing the cells.
  const opacity = useSharedValue(inFlight ? 1 : 0);
  useEffect(() => {
    if (inFlight) {
      setMounted(true);
      const fade = withTiming(1, { duration: Motion.duration.normal });
      // The smile never waits for the grace period.
      opacity.value = shown.current || connected ? fade : withDelay(Motion.loadingGrace, fade);
      shown.current = true;
      return undefined;
    }
    opacity.value = withTiming(0, { duration: Motion.duration.normal });
    const timer = setTimeout(() => { shown.current = false; setMounted(false); }, Motion.duration.normal);
    return () => clearTimeout(timer);
  }, [connected, inFlight, opacity]);
  const appear = useAnimatedStyle(() => ({ opacity: opacity.value }));
  if (!mounted && !inFlight) return null;
  const label = connected ? t('Connected', { ns: 'settings' }) : offline ? t('Offline · reconnecting', { ns: 'common' }) : note ?? t('Connecting', { ns: 'common' });
  return (
    <Animated.View testID="onboarding-progress" pointerEvents={inFlight ? 'auto' : 'none'}
      style={[styles.stage, { backgroundColor: colors.canvasGrouped }, appear]}>
      <View accessible accessibilityRole="progressbar" accessibilityLiveRegion="polite" accessibilityLabel={label}
        accessibilityState={{ busy: !connected }} style={styles.content}>
        {reducedMotion ? <Companion pose="connecting" />
          : <CompanionScene testID="onboarding-stage-cat" scene="listen" phase={connected ? 'ready' : 'wait'} surface={colors.surfaceFloating} />}
        <Text testID="onboarding-stage-label" style={[styles.label, { color: colors.ink }]}>{label}</Text>
      </View>
      {/* The line is always kept, so the cat never moves when Reconnect appears. */}
      <View style={styles.action}>
        {offline && onRetry ? <Button testID="onboarding-reconnect" variant="text" label={t('Reconnect', { ns: 'common' })} onPress={onRetry} /> : null}
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  stage: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center', paddingHorizontal: Space.xl },
  content: { alignItems: 'center' },
  label: { marginTop: Space.lg, fontSize: FontSize.title, lineHeight: LineHeight.title, fontWeight: FontWeight.semibold, textAlign: 'center' },
  action: { minHeight: ControlSize.floatingButton, marginTop: Space.sm },
});
