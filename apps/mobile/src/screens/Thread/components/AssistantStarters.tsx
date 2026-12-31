import React, { useRef } from 'react';
import { Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import Animated, { Easing, FadeInDown, useReducedMotion } from 'react-native-reanimated';
import { ArrowUp } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { assistantStarters } from '../../../chat/conversation-starters';
import { useChatSurfaces, useConversationTheme } from '../../../components/chat/ChatPresentation';
import { Companion } from '../../../components/ui/Companion';
import { ControlSize, FontSize, IconSize, LineHeight, Motion, Radius, Space } from '../../../theme/tokens';

const STAGGER_MS = 40;
/** Below this the cat would crowd out the words. */
const COMPANION_MIN_HEIGHT = 640;

const enter = (index: number) => FadeInDown.duration(Motion.duration.slow).delay(index * STAGGER_MS)
  .easing(Easing.out(Easing.cubic)).withInitialValues({ opacity: 0, transform: [{ translateY: Space.sm }] });

/**
 * The first minute with an assistant: three things worth saying. A tap says it,
 * so the arrow is the composer's own Send arrow.
 */
export function AssistantStarters({ onSend }: Readonly<{ onSend: (text: string) => void }>): React.JSX.Element {
  const { t } = useTranslation('chat');
  const { colors } = useConversationTheme();
  const { card, wallpaper } = useChatSurfaces();
  const reduceMotion = useReducedMotion();
  const { height, fontScale } = useWindowDimensions();
  const sent = useRef(false);
  const material = wallpaper === 'plain' ? colors.surface : card;
  return (
    <View testID="thread-assistant-starters" pointerEvents="box-none" style={styles.space}>
      {wallpaper === 'plain' && height >= COMPANION_MIN_HEIGHT * fontScale
        ? <Companion size={ControlSize.settingsRowComfortable} pose="curious" /> : null}
      <View style={styles.list}>
        {assistantStarters(t).map((text, index) => (
          <Animated.View key={text} entering={reduceMotion ? undefined : enter(index)}>
            <Pressable testID={`thread-assistant-starter-${index}`} accessibilityRole="button"
              accessibilityHint={t('Sends right away')}
              onPress={() => { if (sent.current) return; sent.current = true; onSend(text); }}
              style={({ pressed }) => [styles.row, { backgroundColor: material }, pressed ? styles.pressed : null]}>
              <Text style={[styles.text, { color: colors.ink }]}>{text}</Text>
              <ArrowUp size={IconSize.sm} color={colors.inkTertiary} strokeWidth={2} />
            </Pressable>
          </Animated.View>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  space: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: Space.xl },
  list: { alignSelf: 'stretch', maxWidth: 420, gap: Space.sm, marginHorizontal: Space.sm },
  row: {
    minHeight: ControlSize.settingsRow,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Space.md,
    paddingVertical: Space.md,
    paddingHorizontal: Space.lg,
    borderRadius: Radius.xl,
  },
  text: { flex: 1, fontSize: FontSize.body, lineHeight: LineHeight.body },
  pressed: { opacity: Motion.pressedOpacity, transform: [{ scale: 0.98 }] },
});
