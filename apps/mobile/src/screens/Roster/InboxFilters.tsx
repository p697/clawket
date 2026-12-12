import React from 'react';
import { History, X } from 'lucide-react-native';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { triggerLightImpact } from '../../services/haptics';
import { useAppTheme } from '../../theme';
import { FontSize, FontWeight, HitSize, IconSize, LineHeight, Radius, Space } from '../../theme/tokens';
import type { Inbox, InboxTab } from './inbox';

export type InboxFilterProps = Readonly<{
  inbox: Inbox;
  active: InboxTab;
  onChange: (tab: InboxTab) => void;
}>;

export function InboxFilters({ inbox, active, onChange }: InboxFilterProps): React.JSX.Element {
  const { t } = useTranslation('common');
  const { theme: { colors } } = useAppTheme();
  const choose = (tab: InboxTab) => {
    if (active === tab) return;
    triggerLightImpact();
    onChange(tab);
  };
  const filtered = active === 'updates';
  const tabs = [
    { key: 'chats', label: t('Chats'), count: 0 },
    { key: 'needs', label: t('Needs you'), count: inbox.needs.length },
    { key: 'working', label: t('Working'), count: inbox.working.length },
    { key: 'agents', label: t('Agents'), count: 0 },
  ] as const;
  return (
    <View style={styles.filters}>
      <View style={styles.tabs} accessibilityRole="tablist">
        {tabs.map(({ key, label, count }) => {
          const selected = key === active || (filtered && key === 'chats');
          return (
            <Pressable accessibilityRole="tab" accessibilityState={{ selected }} key={key}
              testID={`inbox-${key}`} onPress={() => choose(key)}
              style={({ pressed }) => [styles.tab, { backgroundColor: pressed ? colors.surface : colors.canvas }]}>
              <Text style={[styles.label, { color: selected ? colors.ink : colors.inkSecondary }, selected && styles.selected]}>
                {label}{count ? ` ${count}` : ''}
              </Text>
              {selected ? <View style={[styles.indicator, { backgroundColor: colors.ink }]} /> : null}
            </Pressable>
          );
        })}
      </View>
      {inbox.updates.length > 0 && (active === 'chats' || filtered) ? (
        <Pressable accessibilityRole="button" accessibilityState={{ selected: filtered }}
          testID="inbox-updates" onPress={() => choose(filtered ? 'chats' : 'updates')}
          style={({ pressed }) => [styles.updates, { backgroundColor: pressed ? colors.surface : colors.accentSoft }]}>
          <History size={IconSize.md} color={colors.ink} />
          <Text style={[styles.label, styles.selected, styles.updateLabel, { color: colors.ink }]}>
            {filtered ? t('Show all chats') : t('While you were away')} · {inbox.updates.length}
          </Text>
          {filtered ? <X size={IconSize.sm} color={colors.ink} /> : null}
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  filters: { marginHorizontal: Space.lg, marginBottom: Space.sm, gap: Space.sm },
  tabs: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' },
  tab: {
    minHeight: HitSize.lg, minWidth: HitSize.md, maxWidth: '100%', paddingHorizontal: Space.sm,
    borderRadius: Radius.full, justifyContent: 'center', alignItems: 'center',
  },
  indicator: { position: 'absolute', bottom: Space.xs, width: Space.xl, height: Space.xs, borderRadius: Radius.full },
  label: { fontSize: FontSize.secondary, fontWeight: FontWeight.regular, lineHeight: LineHeight.secondary },
  selected: { fontWeight: FontWeight.semibold },
  updates: {
    flexDirection: 'row', alignItems: 'center', gap: Space.md, paddingHorizontal: Space.lg, paddingVertical: Space.sm,
    minHeight: HitSize.lg, borderRadius: Radius.card,
  },
  updateLabel: { flex: 1 },
});
