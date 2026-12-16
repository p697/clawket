import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { ChevronDown, ChevronUp } from 'lucide-react-native';
import Animated, { FadeIn, useReducedMotion } from 'react-native-reanimated';
import { useTranslation } from 'react-i18next';
import { unconfirmedSendCopy } from '../../../chat/send-confirmation';
import { useChatSurfaces, useConversationTheme } from '../../../components/chat/ChatPresentation';
import { Button } from '../../../components/ui/Button';
import { FontSize, FontWeight, HitSize, IconSize, LineHeight, Motion, Radius, Space } from '../../../theme/tokens';

const fade = FadeIn.duration(Motion.duration.fast);

/** A local disclosure only. Inspecting a receipt must never resubmit the prompt. */
export function UnconfirmedSend({ id, recorded, onDetails }: {
  id: string;
  recorded: boolean;
  onDetails?: () => void;
}) {
  const { t } = useTranslation('chat');
  const { label, detail } = unconfirmedSendCopy(t, recorded);
  const { colors } = useConversationTheme();
  const { card, service, wallpaper } = useChatSurfaces();
  const [expanded, setExpanded] = useState(false);
  const reduceMotion = useReducedMotion();
  const Chevron = expanded ? ChevronUp : ChevronDown;
  return (
    <View style={styles.container}>
      <Pressable
        testID={`thread-unconfirmed-${id}`}
        accessible
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ expanded }}
        onPress={() => setExpanded(value => !value)}
        style={({ pressed }) => [styles.target, pressed && styles.pressed]}
      >
        <View style={[styles.caption, wallpaper !== 'plain' && { backgroundColor: service.backgroundColor }]}>
          <Text textBreakStrategy="balanced" style={[styles.label, { color: service.textColor }]}>{label}</Text>
          <Chevron size={IconSize.sm} color={service.textColor} accessible={false} />
        </View>
      </Pressable>
      {expanded ? (
        <Animated.View testID={`thread-unconfirmed-note-${id}`}
          entering={reduceMotion ? undefined : fade} style={[styles.note, { backgroundColor: card }]}>
          <Text style={[styles.detail, { color: colors.ink }]}>{detail}</Text>
          {onDetails ? <Button testID={`thread-unconfirmed-details-${id}`} variant="text"
            label={t('Details')} multiline onPress={onDetails} /> : null}
        </Animated.View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { alignItems: 'flex-end' },
  target: {
    minHeight: HitSize.md,
    minWidth: HitSize.md,
    maxWidth: '100%',
    justifyContent: 'center',
  },
  caption: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: Space.sm,
    paddingVertical: Space.xs,
    gap: Space.xs,
    borderRadius: Radius.card,
  },
  label: {
    flexShrink: 1,
    fontSize: FontSize.caption,
    lineHeight: LineHeight.caption,
    fontWeight: FontWeight.semibold,
  },
  pressed: { opacity: 0.72 },
  note: {
    maxWidth: '100%',
    padding: Space.md,
    gap: Space.xs,
    borderRadius: Radius.card,
  },
  detail: { fontSize: FontSize.secondary, lineHeight: LineHeight.secondary },
});
