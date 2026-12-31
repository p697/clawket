import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Plus } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import Animated, { LinearTransition } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { draftCopy } from '../../chat/draft-copy';
import { Button } from '../../components/ui/Button';
import { Companion } from '../../components/ui/Companion';
import { ConnectionUnavailable } from '../../components/ui/ConnectionUnavailable';
import { FloatingButton, FLOATING_PRIMARY_BUTTON_SIZE } from '../../components/ui/FloatingButton';
import { scrollInsets } from '../../components/ui/scrollInsets';
import { Skeleton } from '../../components/ui/Skeleton';
import { SwipeableRow, useSwipeableRowGroup } from '../../components/ui/SwipeableRow';
import { hasAssistants } from '../../inbox-source/ids';
import { useWorkspaceLayout } from '../../navigation/workspace-context';
import { useAppTheme } from '../../theme';
import { ControlSize, FontSize, LineHeight, Motion, Radius, Space } from '../../theme/tokens';
import { useHomeTime } from './ago';
import { ComputerChatsRow } from './ComputerChatsRow';
import { buildHomeRows, homeMood, homeTarget, type HomeRow, type HomeShell } from './home-model';
import { HomeHeader } from './HomeHeader';
import { HomeRowView } from './HomeRowView';
import type { RosterDisplayRow } from './model';
import { RosterBanners, type RosterViewProps } from './RosterScreen';

/** The first screen of 4.0: the user's assistants as people, and one line for the chats on the computers. */
export function HomeView({ home, roster }: { home: HomeShell; roster: RosterViewProps }): React.JSX.Element {
  const { rows, filters, state, recovering = false, refreshing = false, selectedThread } = roster;
  const { facts, labels, computers, online } = home;
  const { t } = useTranslation('common');
  const { theme: { colors } } = useAppTheme();
  const { dismissRoster, paneWidth } = useWorkspaceLayout();
  const insets = useSafeAreaInsets();
  const { fixed, scrollEnd } = scrollInsets(insets.bottom);
  const swipeGroup = useSwipeableRowGroup();
  const timeOf = useHomeTime();
  const draftLabel = draftCopy(t).label;
  const people = useMemo(() => buildHomeRows(rows.filter(({ backendKind }) => hasAssistants(backendKind)), facts, labels), [rows, facts, labels]);
  const mood = useMemo(() => homeMood(people, facts, online), [people, facts, online]);
  const isAwayTogether = people.length > 0 && people.every(({ absence }) => absence === 'away');
  const drafts = useMemo(() => new Set(filters?.drafts?.map(placeOf)), [filters?.drafts]);

  const renderRow = (entry: HomeRow) => {
    const { row, key } = entry;
    const target = homeTarget(entry);
    const { onLongPressRow } = roster;
    const view = (
      <HomeRowView
        testID={`home-row-${key}`}
        home={entry}
        time={timeOf(row.lastActivityAt)}
        draft={drafts.has(placeOf(row)) ? draftLabel : undefined}
        selected={selectedThread !== undefined && placeOf(selectedThread) === placeOf(target)}
        isAwayTogether={isAwayTogether}
        onPress={() => {
          dismissRoster?.();
          (row.locked ? roster.onOpenLockedRow : roster.onOpenRow)(target);
        }}
        onLongPress={onLongPressRow && (() => onLongPressRow(row))}
      />
    );
    const actions = roster.rowSwipeActions?.(row) ?? [];
    return (
      <Animated.View key={key} layout={LinearTransition.duration(Motion.duration.normal)}>
        {actions.length ? <SwipeableRow rowKey={key} testID={`home-swipe-${key}`} actions={actions} group={swipeGroup}>{view}</SwipeableRow> : view}
      </Animated.View>
    );
  };

  const isEmpty = people.length === 0;
  // A coding Agent that cannot be reached is the business of the page behind its line.
  const failure = roster.activeConnectionId && facts.has(roster.activeConnectionId) ? roster.connectionFailure : undefined;
  const downs = [...facts.values()].map(({ down }) => down);
  const isUnreachable = downs.length > 0 && downs.every((down) => down && down !== 'starting');
  const isWaiting = isEmpty && !failure && !isUnreachable && (state === 'loading' || recovering || downs.includes('starting'));
  const reconnect = (isAway: boolean) => <Reconnect isAway={isAway} recovering={recovering} onReconnect={roster.onReconnect ?? roster.onRefresh} />;
  return (
    <View testID="home" onTouchStart={roster.onReviewInteraction} style={[styles.screen, { backgroundColor: colors.canvasGrouped }]}>
      <ScrollView
        testID="home-list"
        style={{ marginBottom: fixed }}
        stickyHeaderIndices={HEADER}
        automaticallyAdjustContentInsets={false}
        contentInsetAdjustmentBehavior="never"
        contentContainerStyle={[styles.content, { paddingBottom: scrollEnd + FLOATING_PRIMARY_BUTTON_SIZE + Space.lg }]}
        onScrollBeginDrag={swipeGroup.closeAll}
        showsVerticalScrollIndicator={false}
        refreshControl={(
          <RefreshControl
            testID="home-refresh-control"
            refreshing={refreshing}
            progressViewOffset={insets.top + ControlSize.settingsRow}
            tintColor={colors.inkSecondary}
            colors={[colors.inkSecondary]}
            onRefresh={() => { void roster.onRefresh(); }}
          />
        )}
      >
        <View style={[styles.top, { paddingTop: insets.top + Space.sm, backgroundColor: colors.canvasGrouped }]}>
          <HomeHeader mood={mood} accountBadge={roster.accountBadge} onOpenAccount={roster.onOpenAccount} onSearch={roster.onSearch}
            onOpenPro={roster.showProEntry ? roster.onOpenPro : undefined} />
        </View>
        <RosterBanners state={state} graceBanner={roster.graceBanner} onGraceAction={roster.onGraceAction} onOpenPro={roster.onOpenPro} />
        {isWaiting ? <Placeholder />
          : isEmpty ? failure ? <ConnectionUnavailable {...failure} compact testID="roster-connection-unavailable" />
            : isUnreachable ? reconnect(true) : <Nobody />
            : <View testID="home-assistants" style={[styles.card, { backgroundColor: colors.surfaceFloating }]}>{people.map(renderRow)}</View>}
        {computers ? (
          <Animated.View layout={LinearTransition.duration(Motion.duration.normal)} style={styles.card}>
            <ComputerChatsRow chats={computers} time={timeOf(computers.lastAt)} onPress={home.onOpenComputers} />
          </Animated.View>
        ) : null}
        {mood.kind === 'away' ? reconnect(isAwayTogether) : null}
      </ScrollView>
      <FloatingButton
        testID="roster-add"
        icon={Plus}
        size="primary"
        appearance="ink"
        accessibilityLabel={t('Add Connection', { ns: 'config' })}
        onPress={roster.onAdd}
        style={[styles.add, {
          right: paneWidth === undefined ? insets.right + Space.xl : undefined,
          end: paneWidth !== undefined ? Space.xl : undefined,
          bottom: insets.bottom + Space.xl,
        }]}
      />
    </View>
  );
}

const HEADER = [0];
const placeOf = ({ connectionId, agentId, sessionKey }: Pick<RosterDisplayRow, 'connectionId' | 'agentId' | 'sessionKey'>): string =>
  JSON.stringify([connectionId, agentId, sessionKey]);

/** The same button for the whole attempt, in the same place. */
function Reconnect({ isAway, recovering, onReconnect }: { isAway: boolean; recovering: boolean; onReconnect: () => void | Promise<void> }): React.JSX.Element {
  const { t } = useTranslation('common');
  const { theme: { colors } } = useAppTheme();
  const [trying, tries] = useState(false);
  const isBusy = trying || recovering;
  const reconnect = useCallback(async () => {
    tries(true);
    try { await onReconnect(); } finally { tries(false); }
  }, [onReconnect]);
  return (
    <View style={styles.away}>
      {isAway ? <Text style={[styles.message, { color: colors.inkSecondary }]}>{t('Your computers are offline')}</Text> : null}
      <Button testID="home-reconnect" variant="card" disabled={isBusy} label={t(isBusy ? 'Reconnecting…' : 'Reconnect')}
        onPress={() => { void reconnect().catch(() => undefined); }} />
    </View>
  );
}

function Nobody(): React.JSX.Element {
  const { t } = useTranslation('common');
  const { theme: { colors } } = useAppTheme();
  return (
    <View testID="home-empty" style={styles.nobody}>
      <Companion pose="curious" />
      <Text style={[styles.message, { color: colors.inkSecondary }]}>{t('Your assistants will show up here')}</Text>
    </View>
  );
}

const WAIT_ROWS = [['34%', '88%'], ['26%', '72%'], ['40%', '80%']] as const;

/** The card before anybody is in it. A wait that is over at once shows nothing. */
function Placeholder(): React.JSX.Element {
  const { t } = useTranslation('common');
  const { theme: { colors } } = useAppTheme();
  const ground = { backgroundColor: colors.line };
  const [shows, show] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => show(true), Motion.loadingGrace);
    return () => clearTimeout(timer);
  }, []);
  return (
    <View testID="home-loading" accessible accessibilityRole="progressbar" accessibilityLabel={t('Loading agents')}
      style={[styles.card, { backgroundColor: colors.surfaceFloating, opacity: shows ? 1 : 0 }]}>
      {WAIT_ROWS.map(([name, said]) => (
        <View key={name} style={styles.waitRow}>
          <Skeleton style={[styles.waitFace, ground]} />
          <View style={styles.waitCopy}>
            <Skeleton style={[styles.waitName, ground, { width: name }]} />
            <Skeleton style={[styles.waitSaid, ground, { width: said }]} />
          </View>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { flexGrow: 1, gap: Space.md },
  top: { paddingBottom: Space.xs },
  card: { marginHorizontal: Space.lg, borderRadius: Radius.xl, overflow: 'hidden' },
  add: { position: 'absolute' },
  away: { alignItems: 'center', gap: Space.md, padding: Space.md },
  nobody: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', gap: Space.xl, padding: Space.xl },
  message: { fontSize: FontSize.secondary, lineHeight: LineHeight.secondary, textAlign: 'center' },
  waitRow: { flexDirection: 'row', alignItems: 'center', gap: Space.md, paddingHorizontal: Space.lg, paddingVertical: Space.md, minHeight: ControlSize.rosterRow },
  waitFace: { width: ControlSize.settingsRow, height: ControlSize.settingsRow, borderRadius: Radius.full },
  waitCopy: { flex: 1, gap: Space.md },
  waitName: { minHeight: 0, height: Space.lg, borderRadius: Radius.full },
  waitSaid: { minHeight: 0, height: Space.md, borderRadius: Radius.full },
});
