import React, { memo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Lock, Pin } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';

import { AGENT_AVATAR_METRICS, AgentAvatar } from '../../components/ui/AgentAvatar';
import { PresenceRing } from '../../components/ui/PresenceRing';
import { resolveSessionTileIcon } from '../../components/ui/sessionKindIcon';
import { triggerLightImpact } from '../../services/haptics';
import { useAppTheme } from '../../theme';
import {
  BorderWidth, FontSize, FontWeight, IconSize, LineHeight, Radius, Space, StatusSize,
} from '../../theme/tokens';
import type { HomeRow } from './home-model';
import { rosterRowName } from './model';

export type HomeRowViewProps = Readonly<{
  home: HomeRow;
  time: string;
  /** Something the user has begun to write there. */
  draft?: string;
  selected?: boolean;
  /** Everybody's computer is offline. The list says so once. */
  isAwayTogether?: boolean;
  onPress: () => void;
  onLongPress?: () => void;
  testID?: string;
}>;

const MUTED = 0.45;

/** An assistant as a person in a list of people: who, what was said last, and whether it wants something. */
export const HomeRowView = memo(function HomeRowView({
  home, time, draft, selected = false, isAwayTogether = false, onPress, onLongPress, testID,
}: HomeRowViewProps): React.JSX.Element {
  const { absence, asking, faded, row, source, unseen, working } = home;
  const { t } = useTranslation(['common', 'settings']);
  const { theme: { colors } } = useAppTheme();
  const name = rosterRowName(row, t);
  const question = typeof asking?.line === 'string' ? asking.line : '';
  const said = question || row.preview || (row.lastActivityAt ? '' : t('No activity yet'));
  const status = asking ? t('Asking you')
    : absence === 'away' ? t('Computer offline')
      : absence === 'paused' ? t('Paused', { ns: 'settings' })
        : absence === 'need' ? t('Needs attention') : undefined;
  const label = [
    name, source, asking ? status : null, draft, said, time, working ? t('Working') : null, unseen ? t('Unread messages') : null,
    row.kind === 'agent' && row.agentPinned ? t('Pinned') : null, asking ? null : status,
  ].filter(Boolean).join(', ');
  const isQuiet = faded || row.locked;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      onPress={onPress}
      onLongPress={onLongPress && (() => { triggerLightImpact(); onLongPress(); })}
      style={({ pressed }) => [
        styles.row, { backgroundColor: pressed || selected ? colors.surface : colors.surfaceFloating },
      ]}
    >
      <View style={[styles.avatar, isQuiet && { opacity: MUTED }]}>
        <AgentAvatar
          variant="home"
          agentId={row.agentId}
          name={row.avatarName ?? row.name}
          emoji={row.emoji}
          avatarUrl={row.avatarUrl}
          platform={row.backendKind}
          status={row.locked ? 'locked' : faded ? 'offline' : 'idle'}
          lockBadge={false}
          badgeIcon={row.kind === 'pinned_session' && row.sessionKind ? resolveSessionTileIcon({
            kind: row.sessionKind, channel: row.sessionChannel, project: row.sessionProject,
          }) : undefined}
        />
        {working ? (
          <PresenceRing testID={testID && `${testID}-working`} tone="working" avatarSize={AGENT_AVATAR_METRICS.home.size} color={colors.ink} />
        ) : null}
      </View>
      <View style={styles.copy}>
        <View style={styles.line}>
          <View style={styles.name}>
            <Text numberOfLines={1} style={[styles.title, { color: isQuiet ? colors.inkSecondary : colors.ink }]}>{name}</Text>
            {row.kind === 'agent' && row.agentPinned ? (
              <Pin size={Space.md} color={colors.inkTertiary} strokeWidth={BorderWidth.strong} />
            ) : null}
          </View>
          <Text numberOfLines={1} maxFontSizeMultiplier={1.3} style={[styles.small, { color: colors.inkSecondary }]}>{time}</Text>
        </View>
        {said || draft ? (
          <View style={styles.said}>
            <Text numberOfLines={2} style={[styles.preview, { color: question ? colors.ink : colors.inkSecondary }]}>
              {draft ? <Text style={[styles.strong, { color: colors.ink }]}>{draft + '  '}</Text> : null}
              {said}
            </Text>
            {row.locked ? (
              <View style={styles.mark}><Lock size={IconSize.sm} color={colors.inkTertiary} strokeWidth={BorderWidth.strong} /></View>
            ) : unseen ? (
              <View style={styles.mark}><View testID={testID && `${testID}-unseen`} style={[styles.dot, { backgroundColor: colors.accent }]} /></View>
            ) : null}
          </View>
        ) : null}
        {source || (status && !isAwayTogether) ? (
          <View style={styles.line}>
            {source ? <Text numberOfLines={1} style={[styles.small, styles.source, { color: colors.inkSecondary }]}>{source}</Text> : null}
            {status && !isAwayTogether ? (
              <Text numberOfLines={1} style={[styles.small, styles.status, asking ? [styles.strong, { color: colors.warn }] : { color: colors.inkSecondary }]}>
                {status}
              </Text>
            ) : null}
          </View>
        ) : null}
      </View>
    </Pressable>
  );
});

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: Space.md, paddingHorizontal: Space.lg, paddingVertical: Space.md },
  avatar: { width: AGENT_AVATAR_METRICS.home.size, height: AGENT_AVATAR_METRICS.home.size },
  copy: { flex: 1, minWidth: 0, justifyContent: 'center', gap: BorderWidth.strong },
  line: { flexDirection: 'row', alignItems: 'center', gap: Space.sm },
  name: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: Space.xs },
  title: { flexShrink: 1, fontSize: FontSize.body, lineHeight: LineHeight.body, fontWeight: FontWeight.semibold },
  said: { flexDirection: 'row', gap: Space.md },
  preview: { flex: 1, minWidth: 0, fontSize: FontSize.secondary, lineHeight: LineHeight.secondary },
  strong: { fontWeight: FontWeight.semibold },
  status: { marginStart: 'auto' },
  small: { fontSize: FontSize.caption, lineHeight: LineHeight.caption, fontVariant: ['tabular-nums'] },
  source: { flex: 1, minWidth: 0 },
  mark: { height: LineHeight.secondary, justifyContent: 'center' },
  dot: { width: StatusSize.dot + BorderWidth.strong, height: StatusSize.dot + BorderWidth.strong, borderRadius: Radius.full },
});
