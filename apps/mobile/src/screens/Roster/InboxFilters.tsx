import React from 'react';
import { Bell, ListFilter, X } from 'lucide-react-native';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { AgentAvatar } from '../../components/ui/AgentAvatar';
import { ChevronRight } from '../../components/ui/DirectionalIcon';
import { triggerLightImpact } from '../../services/haptics';
import { useAppTheme } from '../../theme';
import {
  BorderWidth, FontSize, FontWeight, HitSize, IconSize, LineHeight, Radius, Space, StatusSize,
} from '../../theme/tokens';
import type { Inbox, InboxAgent, InboxTab } from './inbox';
import type { RosterDisplayRow } from './model';

export type InboxFilterProps = Readonly<{
  inbox: Inbox;
  agents: readonly InboxAgent[];
  selectedAgent?: InboxAgent;
  showSource: boolean;
  active: InboxTab;
  onChange: (tab: InboxTab) => void;
  onSelectAgent: (key: string | null) => void;
  onToggleSource: () => void;
}>;

function agentName({ row }: InboxAgent): string {
  const name = row.avatarName || row.name;
  return row.connectionLabel && !name.includes(row.connectionLabel)
    ? `${name} · ${row.connectionLabel}` : name;
}

export function InboxFilters({
  inbox, agents, selectedAgent, active, onChange, onSelectAgent, onOpenRequest, showSource, onToggleSource,
}: InboxFilterProps & { onOpenRequest: (item: RosterDisplayRow) => void }): React.JSX.Element {
  const { t } = useTranslation('common');
  const { theme: { colors } } = useAppTheme();
  const choose = (tab: InboxTab) => {
    if (active === tab) return;
    triggerLightImpact();
    onChange(tab);
  };
  const tabs = [
    { key: 'chats', label: t('All'), count: 0 },
    { key: 'working', label: t('In progress'), count: inbox.working.length },
    { key: 'updates', label: t('Unread'), count: inbox.updates.length },
  ] as const;
  const request = inbox.needs.length === 1 ? inbox.needs[0] : undefined;
  return (
    <View style={styles.filters}>
      {agents.length > 1 && active !== 'needs' ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.avatars}>
          {agents.map((agent, index) => {
            const { row, unread, key } = agent;
            const selected = key === selectedAgent?.key;
            return (
              <Pressable key={key} testID={`inbox-agent-${index}`} accessibilityRole="button"
                accessibilityLabel={[agentName(agent), unread && t('Unread messages')].filter(Boolean).join(', ')}
                accessibilityState={{ selected }}
                onPress={() => { triggerLightImpact(); onSelectAgent(selected ? null : key); }}
                style={({ pressed }) => [
                  styles.avatar, { borderColor: selected ? colors.ink : colors.canvasGrouped },
                  pressed && styles.pressed,
                ]}>
                <AgentAvatar variant="panel" agentId={row.agentId} name={row.avatarName ?? row.name}
                  emoji={row.emoji} avatarUrl={row.avatarUrl} platform={row.backendKind} />
                {unread ? <View style={[styles.dot, { backgroundColor: colors.ink, borderColor: colors.canvasGrouped }]} /> : null}
              </Pressable>
            );
          })}
        </ScrollView>
      ) : null}
      {selectedAgent && active !== 'needs' ? (
        <Pressable testID="inbox-clear-agent" accessibilityRole="button" accessibilityLabel={t('Show all chats')}
          onPress={() => onSelectAgent(null)}
          style={[styles.chip, { backgroundColor: colors.surfaceFloating }]}>
          <Text numberOfLines={1} style={[styles.label, styles.name, { color: colors.ink }]}>{agentName(selectedAgent)}</Text>
          <X size={IconSize.sm} color={colors.inkSecondary} />
        </Pressable>
      ) : null}
      <View style={styles.controls}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} accessibilityRole="tablist" accessibilityLabel={t('Chats')} contentContainerStyle={styles.tabs}>
          {tabs.map(({ key, label, count }) => {
            const selected = key === active;
            return (
              <Pressable accessible accessibilityRole="tab" accessibilityState={{ selected }} key={key}
                testID={`inbox-${key}`} onPress={() => choose(key)}
                style={({ pressed }) => [styles.target, pressed && styles.pressed]}>
                <View style={[styles.tab, selected && { backgroundColor: colors.ink }]}>
                  <Text style={[styles.label, selected && styles.selected, { color: selected ? colors.canvas : colors.inkSecondary }]}>
                    {label}{count ? ` ${count > 99 ? '99+' : count}` : ''}
                  </Text>
                </View>
              </Pressable>
            );
          })}
        </ScrollView>
        <Pressable testID="inbox-sources" accessibilityRole="switch" accessibilityState={{ checked: showSource }}
          accessibilityLabel={t('Show project and device')} onPress={onToggleSource}
          style={({ pressed }) => [
            styles.target, styles.source, (pressed || showSource) && { backgroundColor: colors.surfaceFloating },
          ]}>
          <ListFilter size={IconSize.md} color={showSource ? colors.ink : colors.inkSecondary} />
        </Pressable>
      </View>
      {inbox.needs.length ? (
        <Pressable testID="inbox-needs" accessibilityRole="button" accessibilityState={{ selected: active === 'needs' }}
          onPress={() => {
            if (request) onOpenRequest(request);
            else choose(active === 'needs' ? 'chats' : 'needs');
          }}
          style={({ pressed }) => [
            styles.request,
            { backgroundColor: colors.surfaceFloating, borderColor: active === 'needs' ? colors.ink : colors.line },
            pressed && styles.pressed,
          ]}>
          <Bell size={IconSize.sm} color={colors.ink} />
          <Text numberOfLines={2} style={[styles.label, styles.selected, styles.requestLabel, { color: colors.ink }]}>
            {request
              ? [request.avatarName || request.name, request.attention === 'input' ? t('Waiting for your answer') : t('Waiting for your approval', { ns: 'chat' })].join(' · ')
              : active === 'needs' ? t('Show all chats') : `${t('Needs you')} · ${inbox.needs.length}`}
          </Text>
          <ChevronRight size={IconSize.sm} color={colors.inkSecondary} />
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  filters: { marginBottom: Space.sm, gap: Space.sm },
  avatars: { paddingHorizontal: Space.lg, gap: Space.sm, alignItems: 'center' },
  avatar: {
    width: HitSize.lg, height: HitSize.lg, borderRadius: Radius.full, borderWidth: BorderWidth.strong,
    justifyContent: 'center', alignItems: 'center',
  },
  dot: {
    position: 'absolute', end: 0, bottom: 0, width: StatusSize.attention, height: StatusSize.attention,
    borderWidth: BorderWidth.strong, borderRadius: Radius.full,
  },
  pressed: { opacity: 0.72 },
  chip: {
    alignSelf: 'flex-start', marginHorizontal: Space.lg, paddingHorizontal: Space.md, minHeight: HitSize.md,
    flexDirection: 'row', alignItems: 'center', gap: Space.sm, borderRadius: Radius.full,
  },
  name: { flexShrink: 1 },
  controls: { paddingHorizontal: Space.lg, flexDirection: 'row', alignItems: 'center', gap: Space.xs },
  tabs: { flexDirection: 'row', alignItems: 'center', gap: Space.xs },
  target: { justifyContent: 'center', alignItems: 'center', minHeight: HitSize.md, minWidth: HitSize.md },
  source: { borderRadius: Radius.full },
  tab: {
    minHeight: HitSize.sm, paddingHorizontal: Space.md, paddingVertical: Space.xs,
    borderRadius: Radius.full, justifyContent: 'center', alignItems: 'center',
  },
  label: { fontSize: FontSize.secondary, fontWeight: FontWeight.regular, lineHeight: LineHeight.secondary },
  selected: { fontWeight: FontWeight.semibold },
  request: {
    flexDirection: 'row', alignItems: 'center', gap: Space.md, paddingHorizontal: Space.lg, paddingVertical: Space.sm,
    marginHorizontal: Space.lg, minHeight: HitSize.lg, borderRadius: Radius.card, borderWidth: BorderWidth.hairline,
  },
  requestLabel: { flex: 1 },
});
