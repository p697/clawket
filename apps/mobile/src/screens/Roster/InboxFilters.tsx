import React from 'react';
import { ListFilter, X } from 'lucide-react-native';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { AgentAvatar } from '../../components/ui/AgentAvatar';
import { Companion, type CompanionPose } from '../../components/ui/Companion';
import { ChevronRight } from '../../components/ui/DirectionalIcon';
import { triggerLightImpact } from '../../services/haptics';
import { draftCopy } from '../../chat/draft-copy';
import { requestKind, waitingLabels } from '../../chat/inbox-status';
import { useAppTheme } from '../../theme';
import {
  BorderWidth, FontSize, FontWeight, HitSize, IconSize, LineHeight, Radius, Space, StatusSize,
} from '../../theme/tokens';
import type { Butler, ButlerFact } from './butler';
import { inboxAgentName, type Inbox, type InboxAgent, type InboxTab } from './inbox';
import type { RosterDisplayRow } from './model';

export type InboxFilterProps = Readonly<{
  inbox: Inbox;
  drafts?: readonly RosterDisplayRow[];
  /** What the Companion reports about every connected computer. */
  butler: Butler;
  agents: readonly InboxAgent[];
  selectedAgent?: InboxAgent;
  showSource: boolean;
  active: InboxTab;
  onChange: (tab: InboxTab) => void;
  onSelectAgent: (key: string | null) => void;
  onToggleSource: () => void;
}>;

export function agentFilterLabel({ row }: InboxAgent): string {
  const name = inboxAgentName(row);
  return row.connectionLabel && !name.includes(row.connectionLabel)
    ? `${name} · ${row.connectionLabel}` : name;
}

/** The cat wears the mood of everything it watches: in the home header and beside its report. */
export const BUTLER_POSE: Readonly<Record<Butler['mood'], CompanionPose>> = {
  needs_you: 'alert',
  trouble: 'error',
  working: 'busy',
  quiet: 'idle',
};

export function InboxFilters({
  inbox, drafts, butler, agents, selectedAgent, active, onChange, onSelectAgent, onOpenRequest, showSource, onToggleSource, recovering,
}: InboxFilterProps & { onOpenRequest: (item: RosterDisplayRow) => void; recovering: boolean }): React.JSX.Element {
  const { t } = useTranslation('common');
  const { theme: { colors } } = useAppTheme();
  const choose = (tab: InboxTab) => {
    if (active === tab && tab !== 'drafts') return;
    triggerLightImpact();
    onChange(active === tab ? 'chats' : tab);
  };
  const tabs = [
    { key: 'chats', label: t('All'), count: 0 },
    { key: 'working', label: t('In progress'), count: inbox.working.length },
    { key: 'updates', label: t('Unread'), count: inbox.updates.length },
    ...(drafts?.length ? [{ key: 'drafts' as const, label: draftCopy(t).filter, count: drafts.length }] : []),
  ] as const;
  const [lead, second] = butler.facts;
  // The cat names the one it is about; from two on, or as the second thing, it counts.
  const say = (fact: ButlerFact, named: boolean): string => {
    const { count } = fact;
    const name = inboxAgentName(fact.row);
    if (fact.kind === 'needs_you') {
      const kind = requestKind(fact.row.attention);
      return named && kind
        ? [name, waitingLabels(t)[kind]].join(' · ')
        : t('{{count}} waiting for you', { count });
    }
    if (fact.kind === 'trouble') return named ? t('{{name}} hit a snag', { name }) : t('{{count}} hit a snag', { count });
    return named ? t('{{name}} is working', { name }) : t('{{count}} working', { count });
  };
  const report = lead
    ? [say(lead, lead.count === 1), second ? say(second, false) : ''].filter(Boolean).join(' · ')
    : '';
  const openLead = () => {
    if (!lead) return;
    if (lead.count === 1) onOpenRequest(lead.row);
    else if (lead.kind === 'needs_you') choose(active === 'needs' ? 'chats' : 'needs');
    else {
      // The cat counts every computer; an Agent filter would show fewer than it said.
      onSelectAgent(null);
      onChange(lead.kind === 'trouble' ? 'agents' : 'working');
    }
  };
  return (
    <View style={styles.filters}>
      {agents.length > 1 && active !== 'needs' ? (
        <View style={styles.rail}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.avatars}>
            {agents.map((agent, index) => {
              const { row, unread, key } = agent;
              const selected = key === selectedAgent?.key;
              return (
                <Pressable key={key} testID={`inbox-agent-${index}`} accessibilityRole="button"
                  accessibilityLabel={[agentFilterLabel(agent), unread && t('Unread messages')].filter(Boolean).join(', ')}
                  accessibilityState={{ selected }}
                  onPress={() => { triggerLightImpact(); onSelectAgent(selected ? null : key); }}
                  style={({ pressed }) => [styles.face, pressed && styles.pressed]}>
                  <View style={[styles.avatar, { borderColor: selected ? colors.ink : colors.canvasGrouped }]}>
                    <AgentAvatar variant="panel" agentId={row.agentId} name={row.avatarName ?? row.name}
                      emoji={row.emoji} avatarUrl={row.avatarUrl} platform={row.backendKind} />
                    {unread ? <View style={[styles.dot, { backgroundColor: colors.ink, borderColor: colors.canvasGrouped }]} /> : null}
                  </View>
                  <View style={styles.caption}>
                    <Text numberOfLines={1} maxFontSizeMultiplier={1.3} ellipsizeMode="middle"
                      style={[styles.captionText, styles.name, selected && styles.selected, { color: selected ? colors.ink : colors.inkSecondary }]}>
                      {row.avatarName || row.name}
                    </Text>
                    {row.agentNumber ? <Text numberOfLines={1} maxFontSizeMultiplier={1.3}
                      style={[styles.captionText, { color: colors.ink }]}>#{row.agentNumber}</Text> : null}
                  </View>
                </Pressable>
              );
            })}
          </ScrollView>
          {selectedAgent && recovering ? (
            <Pressable testID="inbox-clear-agent" accessibilityRole="button"
              accessibilityLabel={[agentFilterLabel(selectedAgent), t('Show all chats')].join(', ')}
              onPress={() => onSelectAgent(null)} style={styles.target}>
              <X size={IconSize.md} color={colors.ink} />
            </Pressable>
          ) : null}
        </View>
      ) : null}
      <View style={styles.controls}>
        <View testID="inbox-tabs" accessibilityRole="tablist" accessibilityLabel={t('Chats')} style={styles.tabs}>
          {tabs.map(({ key, label, count }) => {
            const selected = key === active;
            return (
              <Pressable accessible accessibilityRole="tab" accessibilityState={{ selected }} key={key}
                testID={`inbox-${key}`} onPress={() => choose(key)}
                style={({ pressed }) => [styles.target, pressed && styles.pressed]}>
                <View style={[styles.tab, drafts?.length ? styles.compactTab : null, selected && { backgroundColor: colors.ink }]}>
                  <Text style={[styles.label, selected && styles.selected, { color: selected ? colors.canvas : colors.inkSecondary }]}>
                    {label}{count ? ` ${count > 99 ? '99+' : count}` : ''}
                  </Text>
                </View>
              </Pressable>
            );
          })}
        </View>
        <Pressable testID="inbox-sources" accessibilityRole="switch" accessibilityState={{ checked: showSource }}
          accessibilityLabel={t('Show project and device')} onPress={onToggleSource}
          style={({ pressed }) => [
            styles.target, styles.source, (pressed || showSource) && { backgroundColor: colors.surfaceFloating },
          ]}>
          <ListFilter size={IconSize.md} color={showSource ? colors.ink : colors.inkSecondary} />
        </Pressable>
      </View>
      {lead ? (
        <Pressable testID={lead.kind === 'needs_you' ? 'inbox-needs' : 'inbox-butler'} accessibilityRole="button"
          accessibilityState={{ selected: active === 'needs' }}
          onPress={openLead}
          style={({ pressed }) => [
            styles.request,
            { backgroundColor: colors.surfaceFloating, borderColor: active === 'needs' ? colors.ink : colors.line },
            pressed && styles.pressed,
          ]}>
          <Companion testID="inbox-butler-cat" size={IconSize.lg} pose={BUTLER_POSE[lead.kind]} />
          <Text numberOfLines={2} style={[styles.label, styles.selected, styles.requestLabel, { color: colors.ink }]}>
            {active === 'needs' && lead.kind === 'needs_you' && lead.count > 1 ? t('Show all chats') : report}
          </Text>
          <ChevronRight size={IconSize.sm} color={colors.inkSecondary} />
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  filters: { marginBottom: Space.sm, gap: Space.sm },
  rail: { flexDirection: 'row', alignItems: 'center', gap: Space.xs },
  avatars: { paddingHorizontal: Space.md, gap: Space.xs, alignItems: 'center' },
  face: { width: HitSize.lg + Space.lg, alignItems: 'center', gap: Space.xs },
  caption: { flexDirection: 'row', alignItems: 'center', gap: Space.xs, maxWidth: '100%' },
  captionText: { fontSize: FontSize.caption, lineHeight: LineHeight.caption },
  avatar: {
    width: HitSize.lg, height: HitSize.lg, borderRadius: Radius.full, borderWidth: BorderWidth.strong,
    justifyContent: 'center', alignItems: 'center',
  },
  dot: {
    position: 'absolute', end: 0, bottom: 0, width: StatusSize.attention, height: StatusSize.attention,
    borderWidth: BorderWidth.strong, borderRadius: Radius.full,
  },
  pressed: { opacity: 0.72 },
  name: { flexShrink: 1 },
  controls: { paddingHorizontal: Space.lg, flexDirection: 'row', alignItems: 'flex-start', gap: Space.xs },
  tabs: { flex: 1, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: Space.xs },
  target: { justifyContent: 'center', alignItems: 'center', minHeight: HitSize.md, minWidth: HitSize.md, maxWidth: '100%' },
  source: { borderRadius: Radius.full },
  tab: {
    minHeight: HitSize.sm, maxWidth: '100%', paddingHorizontal: Space.md, paddingVertical: Space.xs,
    borderRadius: Radius.full, justifyContent: 'center', alignItems: 'center',
  },
  compactTab: { paddingHorizontal: Space.sm },
  label: { fontSize: FontSize.secondary, fontWeight: FontWeight.regular, lineHeight: LineHeight.secondary },
  selected: { fontWeight: FontWeight.semibold },
  request: {
    flexDirection: 'row', alignItems: 'center', gap: Space.md, paddingHorizontal: Space.lg, paddingVertical: Space.sm,
    marginHorizontal: Space.lg, minHeight: HitSize.lg, borderRadius: Radius.card, borderWidth: BorderWidth.hairline,
  },
  requestLabel: { flex: 1 },
});
