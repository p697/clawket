import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Search, UserRound } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import Animated, {
  Easing, FadeIn, FadeOut, useAnimatedStyle, useReducedMotion, useSharedValue, withSequence, withTiming,
} from 'react-native-reanimated';

import { Companion, type CompanionPose } from '../../components/ui/Companion';
import { FloatingButton, type FloatingButtonBadge } from '../../components/ui/FloatingButton';
import { ProEntryButton } from '../../components/ui/ProEntryButton';
import { useAppTheme } from '../../theme';
import { ControlSize, FontSize, FontWeight, LineHeight, Motion, Space } from '../../theme/tokens';
import type { HomeMood } from './home-model';

const POSE: Readonly<Record<HomeMood['kind'], CompanionPose>> = {
  offline: 'error', away: 'error', asking: 'alert', stuck: 'alert', working: 'busy', quiet: 'idle',
};
const CAT = 34;
/** How long it answers after a touch. */
const ANSWER_MS = 2_400;

export function HomeHeader({ mood, accountBadge, onOpenAccount, onOpenPro, onSearch }: Readonly<{
  mood: HomeMood;
  accountBadge?: FloatingButtonBadge;
  onOpenAccount: () => void;
  /** Absent for a subscriber. */
  onOpenPro?: () => void;
  onSearch: () => void;
}>): React.JSX.Element {
  const { t } = useTranslation(['common', 'config']);
  const [answers, answer] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const said = answers ? answerOf(mood, t) : undefined;
  const title = said ?? titleOf(mood, t);
  return (
    <View testID="home-header" style={styles.header}>
      <Cat pose={answers && mood.kind === 'quiet' ? 'curious' : POSE[mood.kind]} onPress={() => {
        clearTimeout(timer.current);
        answer(true);
        timer.current = setTimeout(() => answer(false), ANSWER_MS);
      }} />
      <Title text={title} />
      <View style={styles.actions}>
        {/* Somebody asking has the room to say so. */}
        {onOpenPro && mood.kind !== 'asking' ? (
          <ProEntryButton testID="roster-pro" besideBrand label={t('Pro', { ns: 'config' })} accessibilityLabel={t('View Pro')} onPress={onOpenPro} />
        ) : null}
        <FloatingButton testID="roster-search" appearance="plain" icon={Search} accessibilityLabel={t('Search')} onPress={onSearch} />
        <FloatingButton testID="roster-account" appearance="plain" icon={UserRound} badge={accountBadge}
          accessibilityLabel={t('Account settings')} onPress={onOpenAccount} />
      </View>
    </View>
  );
}

type T = ReturnType<typeof useTranslation<['common', 'config']>>['t'];

function titleOf(mood: HomeMood, t: T): string {
  if (mood.kind === 'offline') return t('No internet');
  if (mood.kind !== 'asking') return t('Clawket', { ns: 'config' });
  return mood.count > 1 ? t('{{count}} things waiting for you', { count: mood.count }) : t('{{name}} is asking you', { name: mood.name });
}

/** Only what the title does not say already. */
function answerOf(mood: HomeMood, t: T): string | undefined {
  switch (mood.kind) {
    case 'quiet': return t('All good here');
    case 'away': return t('Your computers are offline');
    case 'working': return t('{{name}} is busy', { name: mood.name });
    case 'stuck': return t('{{name}} got stuck', { name: mood.name });
    default: return undefined;
  }
}

function Title({ text }: { text: string }): React.JSX.Element {
  const { theme } = useAppTheme();
  const first = useRef(text);
  const isFirst = first.current === text;
  if (!isFirst) first.current = '';
  return (
    <View style={styles.titleBox} accessibilityLiveRegion="polite">
      <Animated.Text
        key={text}
        testID="roster-title"
        accessibilityRole="header"
        numberOfLines={2}
        maxFontSizeMultiplier={1.3}
        entering={isFirst ? undefined : FadeIn.duration(Motion.duration.normal)}
        exiting={FadeOut.duration(Motion.duration.normal)}
        style={[styles.title, { color: theme.colors.ink }]}
      >{text}</Animated.Text>
    </View>
  );
}

function Cat({ pose, onPress }: { pose: CompanionPose; onPress: () => void }): React.JSX.Element {
  const { t } = useTranslation('common');
  const reduceMotion = useReducedMotion();
  const lift = useSharedValue(0);
  const hop = useCallback(() => {
    onPress();
    if (reduceMotion) return;
    const ease = { easing: Easing.out(Easing.cubic) };
    lift.value = withSequence(
      withTiming(-1, { duration: Motion.duration.fast, ...ease }),
      withTiming(1, { duration: Motion.duration.fast, ...ease }),
      withTiming(0, { duration: Motion.duration.normal, ...ease }),
    );
  }, [lift, onPress, reduceMotion]);
  // It crouches, jumps and lands.
  const style = useAnimatedStyle(() => ({
    transform: [
      { translateY: lift.value > 0 ? -7 * lift.value : -2 * lift.value },
      { scaleX: 1 - 0.05 * lift.value },
      { scaleY: 1 + 0.07 * lift.value },
    ],
  }));
  return (
    <Pressable testID="home-cat" accessibilityRole="button" accessibilityLabel={t('Cat')} onPress={hop} style={styles.cat}>
      <Animated.View style={style}><Companion size={CAT} pose={pose} /></Animated.View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: Space.sm, minHeight: ControlSize.settingsRow, paddingStart: Space.lg, paddingEnd: Space.sm },
  cat: { minWidth: CAT, minHeight: ControlSize.floatingButton, alignItems: 'center', justifyContent: 'center' },
  titleBox: { flex: 1, minWidth: 0, justifyContent: 'center' },
  title: { fontSize: FontSize.display, lineHeight: LineHeight.display, fontWeight: FontWeight.semibold },
  actions: { flexDirection: 'row', alignItems: 'center' },
});
