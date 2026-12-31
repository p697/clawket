import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { isGatewayBackendKind } from '@clawket/agent-protocol';
import { useTranslation } from 'react-i18next';

import { ChevronRight } from '../../components/ui/DirectionalIcon';
import { PlatformDisc } from '../../components/ui/PlatformMark';
import { useAppTheme } from '../../theme';
import {
  BorderWidth, ControlSize, FontSize, FontWeight, IconSize, LineHeight, Radius, Space,
} from '../../theme/tokens';
import type { ComputerChats } from './home-model';

const MARK = 28;
const GLYPH = 0.62;
const MOST_MARKS = 3;

/** All the coding conversations are one line here. Their list lies behind it. */
export function ComputerChatsRow({ chats, time, onPress }: {
  chats: ComputerChats; time: string; onPress: () => void;
}): React.JSX.Element {
  const { t } = useTranslation('common');
  const { theme: { colors } } = useAppTheme();
  const title = t('Chats on your computers');
  const waiting = chats.waiting > 0 ? t('{{count}} waiting', { count: chats.waiting }) : undefined;
  const marks = chats.agents.filter(isGatewayBackendKind).slice(0, MOST_MARKS);
  return (
    <Pressable testID="home-computers" accessibilityRole="button" accessibilityLabel={[title, waiting ?? time].filter(Boolean).join(', ')}
      onPress={onPress} style={({ pressed }) => [styles.row, { backgroundColor: pressed ? colors.surface : colors.surfaceFloating }]}>
      {marks.length ? (
        <View style={styles.marks} accessible={false}>
          {marks.map((kind, index) => (
            <View key={kind} style={[styles.mark, index > 0 && styles.over, { backgroundColor: colors.surfaceFloating }]}>
              <PlatformDisc platform={kind} size={MARK} glyph={GLYPH} ground="surface" />
            </View>
          ))}
        </View>
      ) : null}
      <Text style={[styles.title, { color: colors.ink }]}>{title}</Text>
      <Text numberOfLines={1} maxFontSizeMultiplier={1.3}
        style={[styles.state, waiting ? { color: colors.warn, fontWeight: FontWeight.semibold } : { color: colors.inkSecondary }]}>
        {waiting ?? time}
      </Text>
      <ChevronRight size={IconSize.sm} color={colors.inkTertiary} strokeWidth={BorderWidth.strong} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row', alignItems: 'center', gap: Space.md, minHeight: ControlSize.settingsRowComfortable,
    paddingHorizontal: Space.lg, paddingVertical: Space.md,
  },
  marks: { flexDirection: 'row', marginStart: -BorderWidth.strong },
  mark: { padding: BorderWidth.strong, borderRadius: Radius.full },
  over: { marginStart: -Space.md },
  title: { flex: 1, fontSize: FontSize.body, lineHeight: LineHeight.body, fontWeight: FontWeight.semibold },
  state: { fontSize: FontSize.caption, lineHeight: LineHeight.caption, fontVariant: ['tabular-nums'] },
});
