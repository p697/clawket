import React from 'react';
import {
  Pressable,
  StyleProp,
  StyleSheet,
  Text,
  type ViewStyle,
  View,
} from 'react-native';
import { X, type LucideIcon } from 'lucide-react-native';
import { FloatingButton } from './FloatingButton';
import { useAppTheme } from '../../theme';
import {
  ControlSize,
  FontSize,
  FontWeight,
  IconSize,
  LineHeight,
  Radius,
  Space,
} from '../../theme/tokens';

const PRESSED_OPACITY = 0.72;

export type BannerTone = 'warn' | 'bad' | 'neutral';

export type BannerProps = Readonly<{
  message: string;
  tone?: BannerTone;
  icon?: LucideIcon;
  actionLabel?: string;
  onAction?: () => void;
  /** Make the entire notice the single action, with a separate quiet close control. */
  dismiss?: { label: string; onPress: () => void };
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}>;

export function Banner({
  message,
  tone = 'neutral',
  icon: Icon,
  actionLabel,
  onAction,
  dismiss,
  accessibilityLabel,
  style,
  testID,
}: BannerProps): React.JSX.Element {
  const { theme } = useAppTheme();
  const backgroundColor = tone === 'neutral' ? theme.colors.surface : tone === 'bad' ? theme.colors.badSoft : theme.colors.warnSoft;
  const toneColor = tone === 'neutral' ? theme.colors.inkSecondary : tone === 'bad' ? theme.colors.bad : theme.colors.warn;

  if (dismiss && actionLabel && onAction) {
    return (
      <View testID={testID} style={[styles.banner, { backgroundColor }, style]}>
        <Pressable
          testID={testID ? `${testID}-action` : undefined}
          accessibilityRole="button"
          accessibilityLiveRegion="polite"
          accessibilityLabel={`${accessibilityLabel ?? message} ${actionLabel}`}
          onPress={onAction}
          style={({ pressed }) => [styles.inlineTarget, pressed && styles.pressed]}
        >
          {Icon ? <Icon size={IconSize.sm} color={toneColor} /> : null}
          <Text style={[styles.message, { color: theme.colors.ink }]}>
            {message}{' '}<Text style={styles.inlineAction}>{actionLabel}</Text>
          </Text>
        </Pressable>
        <FloatingButton
          testID={testID ? `${testID}-dismiss` : undefined}
          icon={X}
          iconSize={IconSize.sm}
          appearance="plain"
          accessibilityLabel={dismiss.label}
          onPress={dismiss.onPress}
        />
      </View>
    );
  }

  return (
    <View
      testID={testID}
      accessibilityRole="alert"
      accessibilityLabel={accessibilityLabel ?? message}
      style={[styles.banner, { backgroundColor }, style]}
    >
      {Icon ? <Icon size={IconSize.sm} color={toneColor} /> : null}
      <Text style={[styles.message, { color: theme.colors.ink }]}>
        {message}
      </Text>
      {actionLabel ? (
        onAction ? (
          <Pressable
            testID={testID ? `${testID}-action` : undefined}
            accessibilityRole="button"
            accessibilityLabel={actionLabel}
            onPress={onAction}
            hitSlop={Space.sm}
            style={({ pressed }) => [styles.actionTarget, pressed ? styles.pressed : null]}
          >
            <Text style={[styles.action, { color: theme.colors.ink }]} numberOfLines={1}>
              {actionLabel}
            </Text>
          </Pressable>
        ) : (
          <Text style={[styles.action, { color: theme.colors.ink }]} numberOfLines={1}>
            {actionLabel}
          </Text>
        )
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  banner: {
    minHeight: ControlSize.floatingButton,
    borderRadius: Radius.card,
    paddingVertical: Space.sm,
    paddingHorizontal: Space.md,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Space.sm,
  },
  actionTarget: { minHeight: ControlSize.floatingButton, minWidth: ControlSize.floatingButton, justifyContent: 'center', alignItems: 'center' },
  inlineTarget: { flex: 1, minHeight: ControlSize.floatingButton, flexDirection: 'row', alignItems: 'center', gap: Space.sm },
  inlineAction: { fontWeight: FontWeight.semibold, textDecorationLine: 'underline' },
  message: {
    flex: 1,
    fontSize: FontSize.caption,
    lineHeight: LineHeight.caption,
    fontWeight: FontWeight.regular,
  },
  action: {
    fontSize: FontSize.caption,
    lineHeight: LineHeight.caption,
    fontWeight: FontWeight.semibold,
  },
  pressed: {
    opacity: PRESSED_OPACITY,
  },
});
