import type { LucideIcon } from 'lucide-react-native';
import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleProp, StyleSheet, Text, type ViewStyle, View } from 'react-native';
import Animated, { Easing, FadeIn, FadeOut, withTiming, type EntryExitAnimationFunction } from 'react-native-reanimated';
import { useAppTheme } from '../../theme';
import { createChatGlassStyle, resolveChatPresenceColors } from '../../features/chat-appearance/resolver';
import { useConversationTheme } from '../chat/ChatPresentation';
import {
  ControlSize,
  FontSize,
  FontWeight,
  LineHeight,
  Motion,
  Radius,
  Space,
} from '../../theme/tokens';
import { AgentAvatar, type AgentAttentionTone, type AgentAvatarStatus } from './AgentAvatar';
import type { PlatformKind } from './PlatformMark';
import { PresenceRing, type PresenceRingTone } from './PresenceRing';
import { SwapEntrance } from './SwapEntrance';

/** The header avatar's diameter (`AgentAvatar` header variant). */
const HEADER_AVATAR_SIZE = ControlSize.pill - Space.md;
/** The pill's chrome beside its labels: leading padding, avatar, gap and trailing padding (`styles.pill`). */
const LABEL_INSET = Space.sm + HEADER_AVATAR_SIZE + Space.sm + Space.md;
const NAME_MAX_FONT_SCALE = 1.2;

const PRESSED_OPACITY = 0.88;

/** The name line's room in a pill whose slot is `slotWidth` wide, and the name's size at the system font scale. */
export function resolveHeaderPillNameLine(slotWidth: number, fontScale: number): Readonly<{ width: number; fontSize: number }> {
  return {
    width: slotWidth - LABEL_INSET,
    fontSize: FontSize.secondary * Math.min(fontScale > 0 ? fontScale : 1, NAME_MAX_FONT_SCALE),
  };
}

export type HeaderPillProps = Readonly<{
  icon?: LucideIcon;
  agentId: string;
  name: string;
  /** A disambiguating number must survive truncating a long title. */
  nameNumber?: number;
  avatarName?: string;
  subtitle: string;
  subtitleEllipsizeMode?: 'head' | 'middle' | 'tail' | 'clip';
  /**
   * The Agent's presence (A+ chat design, 2026-09-30): `working` turns an
   * accent arc around the avatar and colors the subtitle (the status sentence)
   * in the accent; `attention` breathes a full ring and colors it amber.
   */
  presence?: PresenceRingTone | null;
  /** An idle Agent that can answer: its "Online" subtitle takes the accent, as in Telegram. */
  online?: boolean;
  emoji?: string | null;
  avatarUrl?: string | null;
  /** The Agent's backend: a product Agent wears the official mark, as on the roster. */
  platform?: PlatformKind | null;
  status?: AgentAvatarStatus;
  attentionTone?: AgentAttentionTone;
  /** `glass` floats the pill over a chat wallpaper on translucent chrome. */
  material?: 'surface' | 'glass' | 'plain';
  onPress?: () => void;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}>;

export function HeaderPill({
  icon: Icon,
  agentId,
  name,
  nameNumber,
  avatarName,
  subtitle,
  subtitleEllipsizeMode = 'tail',
  presence = null,
  online = false,
  emoji,
  avatarUrl,
  platform,
  status = 'idle',
  attentionTone,
  material = 'surface',
  onPress,
  accessibilityLabel,
  accessibilityHint,
  style,
  testID,
}: HeaderPillProps): React.JSX.Element {
  const { theme } = useAppTheme();
  const conversation = useConversationTheme();
  const presenceColors = useMemo(() => resolveChatPresenceColors(conversation), [conversation]);
  const subtitleColor = presence === 'working' || (!presence && online) ? presenceColors.working
    : presence === 'attention' ? presenceColors.attentionText : theme.colors.inkSecondary;
  // The sentence shown when the header appears stays still; a new one enters.
  const [subtitleReady, setSubtitleReady] = useState(false);
  useEffect(() => { setSubtitleReady(true); }, []);
  const chrome = useMemo(
    () => material === 'glass' ? createChatGlassStyle(theme) : material === 'plain' ? styles.plain : { backgroundColor: theme.colors.surface },
    [material, theme],
  );
  const content = (
    <>
      <View style={styles.avatarSlot}>
        {Icon ? <Icon size={24} color={theme.colors.inkSecondary} strokeWidth={1.5} /> : <AgentAvatar
          testID={testID ? `${testID}-avatar` : undefined}
          agentId={agentId}
          name={avatarName ?? name}
          emoji={emoji}
          avatarUrl={avatarUrl}
          platform={platform}
          variant="header"
          status={status}
          attentionTone={attentionTone}
        />}
        {presence ? (
          <Animated.View key={presence} style={styles.ringLayer} pointerEvents="none"
            entering={FadeIn.duration(Motion.status.duration)} exiting={FadeOut.duration(Motion.status.duration)}>
            <PresenceRing
              testID={testID ? `${testID}-${presence}` : undefined}
              tone={presence}
              avatarSize={HEADER_AVATAR_SIZE}
              color={presence === 'working' ? presenceColors.working : presenceColors.attentionRing}
            />
          </Animated.View>
        ) : null}
      </View>
      <View style={styles.labels}>
        <View style={styles.nameLine}>
          <Text style={[styles.name, { color: theme.colors.ink }]} numberOfLines={1} maxFontSizeMultiplier={NAME_MAX_FONT_SCALE}>
            {name}
          </Text>
          {nameNumber ? <Text testID={testID && `${testID}-number`} numberOfLines={1} maxFontSizeMultiplier={NAME_MAX_FONT_SCALE}
            style={[styles.name, styles.number, { color: theme.colors.ink }]}>#{nameNumber}</Text> : null}
        </View>
        {subtitle.trim() ? <SwapEntrance swapKey={subtitle} ready={subtitleReady} entering={statusRiseIn}
          reducedEntering={statusFadeIn} testID={testID ? `${testID}-subtitle-motion` : undefined}>
          <Text
            testID={testID ? `${testID}-subtitle` : undefined}
            style={[styles.subtitle, { color: subtitleColor }]}
            numberOfLines={1}
            maxFontSizeMultiplier={1}
            ellipsizeMode={subtitleEllipsizeMode}
          >
            {subtitle}
          </Text>
        </SwapEntrance> : null}
      </View>
    </>
  );

  const rootStyle = [styles.pill, chrome, style];
  if (!onPress) {
    return <View testID={testID} style={rootStyle}>{content}</View>;
  }

  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? name}
      accessibilityHint={accessibilityHint}
      onPress={onPress}
      style={({ pressed }) => [rootStyle, pressed ? styles.pressed : null]}
    >
      {content}
    </Pressable>
  );
}

const STATUS_DURATION = Motion.status.duration;
const STATUS_RISE = Motion.status.rise;
/**
 * A new status sentence fades in as it rises a few points (A+ motion, 200 ms).
 * It enters as its own view, so its first frame is already transparent: a
 * shared value reset after the text changed showed the new words for a few
 * frames before they faded in (device recording 2026-10-01).
 */
const statusRiseIn: EntryExitAnimationFunction = () => {
  'worklet';
  return {
    initialValues: { opacity: 0, transform: [{ translateY: STATUS_RISE }] },
    animations: {
      opacity: withTiming(1, { duration: STATUS_DURATION, easing: Easing.out(Easing.quad) }),
      transform: [{ translateY: withTiming(0, { duration: STATUS_DURATION, easing: Easing.out(Easing.quad) }) }],
    },
  };
};
const statusFadeIn = FadeIn.duration(STATUS_DURATION);

const styles = StyleSheet.create({
  pill: {
    height: ControlSize.pill,
    maxWidth: '100%',
    borderRadius: Radius.full,
    paddingLeft: Space.sm,
    paddingRight: Space.md,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Space.sm,
  },
  plain: {
    alignSelf: 'stretch',
    height: ControlSize.floatingButton,
    paddingLeft: 0,
    paddingRight: 0,
    borderRadius: Radius.card,
  },
  avatarSlot: {
    width: HEADER_AVATAR_SIZE,
    height: HEADER_AVATAR_SIZE,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // The ring centres itself on its parent, so its fade layer covers the avatar box.
  ringLayer: {
    ...StyleSheet.absoluteFill,
  },
  labels: {
    flexShrink: 1,
  },
  nameLine: { flexDirection: 'row', alignItems: 'center', gap: Space.xs },
  number: { flexShrink: 0 },
  name: {
    flexShrink: 1,
    fontSize: FontSize.secondary,
    lineHeight: LineHeight.caption,
    fontWeight: FontWeight.semibold,
    includeFontPadding: false,
  },
  subtitle: {
    fontSize: FontSize.caption,
    lineHeight: LineHeight.secondary - Space.xs,
    fontWeight: FontWeight.regular,
    includeFontPadding: false,
  },
  pressed: {
    opacity: PRESSED_OPACITY,
  },
});
