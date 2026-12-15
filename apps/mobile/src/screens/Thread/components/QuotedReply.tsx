import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Reply, X } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { useAppTheme } from '../../../theme';
import { ControlSize, FontSize, IconSize, Radius, Space } from '../../../theme/tokens';

export function QuotedReply({ text, onEdit, onRemove }: Readonly<{
  text: string;
  onEdit(): void;
  onRemove(): void;
}>) {
  const { theme: { colors } } = useAppTheme();
  const { t } = useTranslation('chat');
  const label = text.replace(/\s+/g, ' ').trim();
  return (
    <View testID="composer-quote" style={[styles.row, { backgroundColor: colors.surface }]}>
      <Pressable testID="composer-edit-quote" accessibilityRole="button"
        accessibilityLabel={t('Edit quote') + ', ' + label} onPress={onEdit}
        style={({ pressed }) => [styles.body, { opacity: pressed ? 0.65 : 1 }]}>
        <Reply size={IconSize.md} color={colors.inkSecondary} />
        <Text numberOfLines={2} style={[styles.text, { color: colors.ink }]}>{label}</Text>
      </Pressable>
      <Pressable testID="composer-remove-quote" accessibilityRole="button" accessibilityLabel={t('Remove quote')}
        onPress={onRemove} style={({ pressed }) => [styles.remove, { opacity: pressed ? 0.65 : 1 }]}>
        <X size={IconSize.md} color={colors.inkSecondary} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', borderRadius: Radius.card },
  body: { flex: 1, flexDirection: 'row', alignItems: 'center', minHeight: ControlSize.floatingButton,
    gap: Space.sm, paddingStart: Space.md, paddingVertical: Space.xs },
  text: { flexShrink: 1, fontSize: FontSize.secondary },
  remove: { minWidth: ControlSize.floatingButton, minHeight: ControlSize.floatingButton,
    alignItems: 'center', justifyContent: 'center' },
});
