import React, { useEffect, useRef } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useReducedMotion, useSharedValue, withDelay, withTiming } from 'react-native-reanimated';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/Button';
import { Companion } from '../../components/ui/Companion';
import { ChevronRight } from '../../components/ui/DirectionalIcon';
import { PlatformMark } from '../../components/ui/PlatformMark';
import { useAppTheme } from '../../theme';
import { ControlSize, FontSize, FontWeight, HitSize, IconSize, LineHeight, Motion, Radius, Space } from '../../theme/tokens';
import { agentName, ASSISTANTS, OTHER_AGENTS, type AssistantBackendKind } from './model';
import { SetupPage } from './SetupPage';

/** The cat stands behind the first card: this much of it stays hidden once it is up. */
const CAT_HIDDEN = 22;
const CAT_HEIGHT = 88;
const MARK = 24;

export type DoorwayScreenProps = Readonly<{
  onViewed?: () => void;
  onAssistant: (backendKind: AssistantBackendKind) => void;
  onOthers: () => void;
  onHaveCode: () => void;
  onNoAssistant: () => void;
  onBack?: () => void;
  headerRight?: React.ReactNode;
}>;

/**
 * The first page: one question, answered by tapping the assistant the person already talks to. Nothing
 * here explains pairing; the next page does the talking.
 */
export function DoorwayScreen({ onViewed, onAssistant, onOthers, onHaveCode, onNoAssistant, onBack, headerRight }: DoorwayScreenProps): React.JSX.Element {
  const { t } = useTranslation('config');
  const { theme: { colors } } = useAppTheme();
  const viewed = useRef(false);
  useEffect(() => {
    if (viewed.current) return;
    viewed.current = true;
    onViewed?.();
  }, [onViewed]);
  const card = ({ pressed }: { pressed: boolean }) => [
    styles.card, { backgroundColor: colors.surfaceFloating }, pressed && styles.pressed,
  ];
  // What people remember about each one, since both are "an assistant on your computer".
  const hints: Readonly<Record<AssistantBackendKind, string>> = {
    openclaw: t('The one with the lobster'),
    hermes: t('The one from Nous Research'),
  };
  return (
    <SetupPage testID="onboarding-doorway" onBack={onBack} headerRight={headerRight} footer={<>
      <Button testID="onboarding-have-code" variant="text" multiline label={t('I have a pairing code or QR code')} onPress={onHaveCode} />
      <Button testID="onboarding-no-assistant" variant="text" multiline label={t('I don’t have an assistant yet')} onPress={onNoAssistant} />
    </>}>
      <View style={styles.space} />
      <View style={styles.hero}>
        <Text accessibilityRole="header" style={[styles.title, { color: colors.ink }]}>{t('Which one is your assistant?')}</Text>
        <PeekingCat />
      </View>
      <View style={styles.choices}>
        {ASSISTANTS.map((kind) => (
          <Pressable key={kind} testID={`onboarding-assistant-${kind}`} accessibilityRole="button"
            accessibilityLabel={`${agentName(kind, t)}, ${hints[kind]}`} onPress={() => onAssistant(kind)} style={card}>
            <View style={styles.mark}><PlatformMark platform={kind} balanced /></View>
            <View style={styles.copy}>
              <Text style={[styles.name, { color: colors.ink }]}>{agentName(kind, t)}</Text>
              <Text style={[styles.hint, { color: colors.inkSecondary }]}>{hints[kind]}</Text>
            </View>
            <ChevronRight size={IconSize.sm} color={colors.inkTertiary} strokeWidth={1.75} />
          </Pressable>
        ))}
        <Pressable testID="onboarding-others" accessibilityRole="button" accessibilityLabel={t('Other agents')} onPress={onOthers}
          style={({ pressed }) => [styles.card, styles.others, { backgroundColor: colors.surfaceFloating }, pressed && styles.pressed]}>
          <Text style={[styles.othersLabel, { color: colors.ink }]}>{t('Other agents')}</Text>
          <View style={styles.marks}>
            {OTHER_AGENTS.map((kind) => <PlatformMark key={kind} platform={kind} size={MARK} balanced />)}
          </View>
          <ChevronRight size={IconSize.sm} color={colors.inkTertiary} strokeWidth={1.75} />
        </Pressable>
      </View>
      <View style={styles.space} />
    </SetupPage>
  );
}

/** Comes up from behind the first card once, then only looks around. */
function PeekingCat(): React.JSX.Element {
  const reducedMotion = useReducedMotion();
  const down = useSharedValue(reducedMotion ? 0 : CAT_HEIGHT);
  useEffect(() => {
    if (reducedMotion) return;
    down.value = withDelay(Motion.duration.slow, withTiming(0, { duration: Motion.duration.slow, easing: Easing.out(Easing.cubic) }));
  }, [down, reducedMotion]);
  const rise = useAnimatedStyle(() => ({ transform: [{ translateY: down.value }] }));
  return (
    <View testID="onboarding-cat" style={styles.cat} pointerEvents="none" accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Animated.View style={rise}><Companion pose="curious" /></Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  space: { flexGrow: 1, minHeight: Space.sm },
  hero: { flexDirection: 'row', alignItems: 'flex-end', gap: Space.md },
  title: { flex: 1, fontSize: FontSize.display, lineHeight: LineHeight.display, fontWeight: FontWeight.semibold, paddingBottom: Space.xl },
  cat: { height: CAT_HEIGHT - CAT_HIDDEN, marginRight: Space.lg, overflow: 'hidden' },
  choices: { gap: Space.md },
  card: {
    flexDirection: 'row', alignItems: 'center', gap: Space.lg, minHeight: ControlSize.rosterRow,
    paddingHorizontal: Space.lg, paddingVertical: Space.lg, borderRadius: Radius.xl,
  },
  pressed: { transform: [{ scale: 0.98 }] },
  mark: { width: HitSize.md, height: HitSize.md, alignItems: 'center', justifyContent: 'center' },
  copy: { flex: 1, gap: 2 },
  name: { fontSize: FontSize.body, lineHeight: LineHeight.body, fontWeight: FontWeight.semibold },
  hint: { fontSize: FontSize.secondary, lineHeight: LineHeight.secondary },
  others: { minHeight: ControlSize.settingsRowComfortable, paddingVertical: Space.md, gap: Space.md },
  othersLabel: { flex: 1, fontSize: FontSize.body, lineHeight: LineHeight.body },
  marks: { flexDirection: 'row', alignItems: 'center', gap: Space.xs },
});
