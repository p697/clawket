import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { CalendarClock } from 'lucide-react-native';
import { describeScheduledRuns } from '../../chat/scheduled-runs';
import { FontSize, HitSize, IconSize, LineHeight, Motion, Radius, Space } from '../../theme/tokens';
import { ChevronRight } from '../ui/DirectionalIcon';
import { useChatSurfaces, useConversationTheme } from './ChatPresentation';
import type { CronRunRow } from './CronRunsSheet';

/**
 * Neighbouring scheduled results folded into one quiet line (4.0 conversation).
 * Work that went well should not take the page; only a failure's own words are red.
 */
export function CronFold({ runs, onOpen, testID }: Readonly<{
  /** Newest first, as the timeline groups them. */
  runs: ReadonlyArray<CronRunRow>;
  onOpen: () => void;
  testID?: string;
}>): React.JSX.Element {
  const { t } = useTranslation('chat');
  const { colors } = useConversationTheme();
  const { card, wallpaper } = useChatSurfaces();
  const { before, failure, after } = describeScheduledRuns(t, runs);
  return (
    <View style={styles.row}>
      <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={`${before}${failure}${after}`}
        accessibilityHint={t('Shows each run')} onPress={onOpen}
        style={({ pressed }) => [styles.pill, { backgroundColor: wallpaper === 'plain' ? colors.surface : card },
          pressed ? styles.pressed : null]}>
        <CalendarClock size={IconSize.sm} color={colors.inkSecondary} strokeWidth={2} />
        <Text style={[styles.label, { color: colors.inkSecondary }]}>
          {before}{failure ? <Text style={{ color: colors.bad }}>{failure}</Text> : null}{after}
        </Text>
        <ChevronRight size={IconSize.sm} color={colors.inkTertiary} strokeWidth={2} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { alignItems: 'flex-start' },
  pill: {
    minHeight: HitSize.md,
    maxWidth: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: Space.sm,
    paddingVertical: Space.sm,
    paddingHorizontal: Space.md,
    borderRadius: Radius.xl,
  },
  label: { flexShrink: 1, fontSize: FontSize.secondary, lineHeight: LineHeight.secondary, fontVariant: ['tabular-nums'] },
  pressed: { opacity: Motion.pressedOpacity },
});
