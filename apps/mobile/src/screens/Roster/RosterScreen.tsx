import { useWorkspaceLayout } from '../../navigation/workspace-context';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
  type ListRenderItem,
} from 'react-native';
import {
  Bot,
  EyeOff,
  MonitorSmartphone,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Search,
  SquarePen,
  Settings2,
  UserRound,
  X,
} from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  getConnectionRuntime,
  useConnections,
  useRoster,
} from '../../connection';
import { ConnectionUnavailable, type ConnectionUnavailableProps } from '../../components/ui/ConnectionUnavailable';
import { Companion } from '../../components/ui/Companion';
import { scrollInsets } from '../../components/ui/scrollInsets';
import { ArrowLeft } from '../../components/ui/DirectionalIcon';
import { Banner } from '../../components/ui/Banner';
import { ConnectionStatusPill } from '../../components/ui/ConnectionStatusPill';
import { ConfirmationModal } from '../../components/ui/ConfirmationModal';
import { FloatingButton, FLOATING_PRIMARY_BUTTON_SIZE, formatFloatingButtonBadgeCount, type FloatingButtonBadge } from '../../components/ui/FloatingButton';
import { ProEntryButton } from '../../components/ui/ProEntryButton';
import { RenameSheet } from '../../components/ui/RenameSheet';
import { RosterRow } from '../../components/ui/RosterRow';
import { resolveSessionTileIcon } from '../../components/ui/sessionKindIcon';
import {
  SettingsDivider,
  SettingsGroup,
  SettingsRow,
} from '../../components/ui/SettingsGroup';
import { ChoiceRow } from '../../components/ui/SetupPrimitives';
import { Sheet } from '../../components/ui/Sheet';
import {
  SwipeableRow,
  useSwipeableRowGroup,
  type SwipeableRowAction,
} from '../../components/ui/SwipeableRow';
import { LoadingState, useLoadingHandoff } from '../../components/ui/LoadingState';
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
import {
  cronSessionName,
  formatPreviewLine,
  relativeTime,
  type RelativeTimeTranslator,
} from '../../utils/chat-message';
import { formatThreadClockTime, localDayNumber } from '../Thread/timestamps';
import { NewChatSheet, chatTargets } from './NewChatSheet';
import { buildButler } from './butler';
import { buildInbox, inboxAgents, inboxSources, scopeInbox, type InboxTab } from './inbox';
import { useComposerDraftPresence } from '../../services/composer-drafts';
import { rosterAgentNumbers } from '../../chat/rosterLabels';
import { draftCopy } from '../../chat/draft-copy';
import { agentFilterLabel, BUTLER_POSE, InboxFilters, type InboxFilterProps } from './InboxFilters';
import {
  buildRosterRows,
  resolveRosterBackendMarks,
  resolveRosterLiveConnectionIds,
  resolveRosterPageState,
  rosterBackendAccessibilityName,
  type RosterDisplayRow,
  type RosterModelOptions,
  type RosterPageState,
} from './model';
import {
  assembleRosterAddActions,
  assembleRosterRowActions,
  assembleRosterSwipeActions,
  type RosterAddAction,
  type RosterRowAction,
} from './actions';

type MaybePromise = void | Promise<void>;



export type RosterGraceBanner = Readonly<{
  message: string;
  actionLabel: string;
}>;

export type RosterViewProps = Readonly<{
  selectedThread?: Readonly<{ connectionId: string; agentId: string; sessionKey: string }>;
  connectionFailure?: ConnectionUnavailableProps;
  state: RosterPageState;
  /** The active connection is still opening; the first-load label says so. */
  connecting?: boolean;
  rows: ReadonlyArray<RosterDisplayRow>;
  filters?: InboxFilterProps;
  activeConnectionId: string | null;
  /** Rows of these connections carry the live dot; see `resolveRosterLiveConnectionIds`. */
  liveConnectionIds?: ReadonlySet<string>;
  refreshing?: boolean;
  graceBanner?: RosterGraceBanner;
  accountBadge?: FloatingButtonBadge;
  showProEntry?: boolean;
  recovering?: boolean;
  showOfflineBanner?: boolean;
  showErrorBanner?: boolean;
  rosterError?: boolean;
  onReviewInteraction?: () => void;
  onCompose?: () => void;
  onOpenAccount: () => void;
  onSearch: () => void;
  onAdd: () => void;
  onOpenRow: (row: RosterDisplayRow) => void;
  onOpenLockedRow: (row: RosterDisplayRow) => void;
  onLongPressRow?: (row: RosterDisplayRow) => void;
  /** Trailing swipe tray per row; rows without actions do not swipe. */
  rowSwipeActions?: (row: RosterDisplayRow) => ReadonlyArray<SwipeableRowAction>;
  onRefresh: () => MaybePromise;
  onReconnect?: () => MaybePromise;
  onGraceAction?: () => void;
  onOpenPro?: () => void;
}>;

export type RosterScreenProps = Readonly<{
  presentation?: 'page' | 'sidebar';
  selectedThread?: RosterViewProps['selectedThread'];
  onManageActiveConnection?: (connectionId: string) => void;
  pinnedSessionKeys?: RosterModelOptions['pinnedSessionKeys'];
  agentPreferences?: RosterModelOptions['agentPreferences'];
  canAccessAgent?: RosterModelOptions['canAccessAgent'];
  canCreateAgent?: boolean;
  /** Free tier already holds its one connection; the row shows the Pro lock and `onAdd` opens the paywall. */
  addConnectionLocked?: boolean;
  canRenamePinnedSession?: boolean;
  graceBanner?: RosterGraceBanner;
  isPro?: boolean;
  sessionHistoryGraceActive?: boolean;
  manualSessions?: ReadonlyArray<{ connectionId: string; agentId: string; key: string }>;
  accountAttentionCount?: number;
  onReviewInteraction?: () => void;
  onReviewBusyChange?: (busy: boolean) => void;
  onOpenAccount: () => void;
  onSearch: () => void;
  onAdd: () => void;
  onOpenRow: (row: RosterDisplayRow) => void;
  onOpenLockedRow: (row: RosterDisplayRow) => void;
  onLongPressRow?: (row: RosterDisplayRow) => void;
  onChatCreated?: React.ComponentProps<typeof NewChatSheet>['onCreated'];
  onCreateAgent?: () => void;
  onCreateAgentLocked?: () => void;
  onToggleAgentPinned?: (row: RosterDisplayRow) => MaybePromise;
  /** Opens the row's connection page: reconnect, pause, rename, details and removal live there. */
  onManageConnection?: (row: RosterDisplayRow) => void;
  onRemoveConnection?: (row: RosterDisplayRow) => MaybePromise;
  onUnpinSession?: (row: RosterDisplayRow) => MaybePromise;
  onRenameSession?: (row: RosterDisplayRow, title: string) => MaybePromise;
  onGraceAction?: () => void;
  onOpenPro?: () => void;
}>;

function ActionRows({
  actions,
  label,
  onPress,
}: Readonly<{
  actions: ReadonlyArray<string>;
  label: (action: string) => string;
  onPress: (action: string) => void;
}>): React.JSX.Element {
  return (
    <SettingsGroup chrome="plain" style={styles.actionRows}>
      {actions.map((action, index) => (
        <React.Fragment key={action}>
          {index > 0 ? <SettingsDivider /> : null}
          <SettingsRow
            testID={`roster-action-${action}`}
            title={label(action)}
            onPress={() => onPress(action)}
          />
        </React.Fragment>
      ))}
    </SettingsGroup>
  );
}

/**
 * The add sheet is the product's main growth entry, so each option explains
 * what it creates and which level of the roster it lands on.
 */
function RosterAddChoices({
  actions,
  addConnectionLocked,
  createAgentLocked,
  connectionLabel,
  onPress,
}: Readonly<{
  actions: ReadonlyArray<RosterAddAction>;
  addConnectionLocked: boolean;
  createAgentLocked: boolean;
  connectionLabel: string | null;
  onPress: (action: RosterAddAction) => void;
}>): React.JSX.Element {
  const { t } = useTranslation(['chat', 'config']);
  return (
    <View style={styles.addChoices}>
      {actions.map((action) => (action === 'create_agent' ? (
        <ChoiceRow
          key={action}
          testID="roster-action-create_agent"
          icon={Bot}
          title={t('New Agent', { ns: 'chat' })}
          description={connectionLabel
            ? t('Create another agent on {{connection}}', { ns: 'config', connection: connectionLabel })
            : t('Create another agent on this connection', { ns: 'config' })}
          locked={createAgentLocked}
          onPress={() => onPress(action)}
        />
      ) : (
        <ChoiceRow
          key={action}
          testID="roster-action-add_connection"
          icon={MonitorSmartphone}
          title={t('Add Connection', { ns: 'config' })}
          description={t('OpenClaw, Hermes, Codex and more', { ns: 'config' })}
          locked={addConnectionLocked}
          onPress={() => onPress(action)}
        />
      )))}
    </View>
  );
}

function resolveAccountBadge(attentionCount: number): FloatingButtonBadge | undefined {
  if (attentionCount > 0) {
    return { tone: 'bad', count: attentionCount };
  }
  return undefined;
}

function RosterHeader({
  filters,
  accountBadge,
  showProEntry,
  status,
  onOpenAccount,
  onOpenPro,
  onSearch,
  onCompose,
}: Pick<
  RosterViewProps,
  'filters' | 'accountBadge' | 'showProEntry' | 'onOpenAccount' | 'onOpenPro' | 'onSearch' | 'onCompose'
> & Readonly<{ status?: React.ReactNode }>): React.JSX.Element {
  const { t } = useTranslation(['common', 'config']);
  const { theme } = useAppTheme();
  const chats = Boolean(filters && filters.active !== 'agents');
  const selected = chats && !status ? filters?.selectedAgent : undefined;
  const [headerWidth, setHeaderWidth] = useState<number>();
  // Reserve the largest supported wordmark, then drop the whole word on narrow panes.
  // Measuring the row (not the word itself) avoids oscillating after it disappears.
  const buttons = 1 + Number(Boolean(filters)) + Number(Boolean(onCompose));
  const toolsWidth = buttons * (ControlSize.floatingButton + Space.xs);
  const proWidth = showProEntry && onOpenPro ? ControlSize.settingsRow + Space.sm : 0;
  // Keep an actionable reconnect label between Account and Search. On
  // compact panes a transient recovery action takes priority over Pro.
  const statusWidth = headerWidth === undefined ? Infinity
    : headerWidth - toolsWidth - ControlSize.floatingButton - Space.lg;
  const roomForPro = !status || statusWidth >= ControlSize.settingsRow * 3
    + (chats ? proWidth : ControlSize.rosterRow + Space.sm);
  const badgeWidth = accountBadge?.count ? Space.xxl : 0;
  const iconOnly = headerWidth !== undefined
    && headerWidth - toolsWidth - proWidth - badgeWidth < IconSize.lg + Space.sm + FontSize.title * 5;

  return (
    <View testID="roster-header" pointerEvents="box-none" style={styles.headerRow}
      onLayout={({ nativeEvent }) => setHeaderWidth(nativeEvent.layout.width)}>
      <View style={styles.accountActions}>
        {chats && !status ? (
          <Pressable testID="roster-account" onPress={onOpenAccount} accessibilityRole="button"
            accessibilityLabel={[t('Account settings'), accountBadge?.count].filter(Boolean).join(', ')}
            style={({ pressed }) => [styles.homeBrand, pressed && { opacity: 0.72 }]}>
            <Companion testID="roster-brand-cat" size={IconSize.lg} pose={filters ? BUTLER_POSE[filters.butler.mood] : 'idle'} />
            {!iconOnly && !selected && <Text testID="roster-title" numberOfLines={1} maxFontSizeMultiplier={1.25}
              style={[styles.wordmark, { color: theme.colors.ink }]}>{t('Clawket', { ns: 'config' })}</Text>}
            {accountBadge?.count ? (
              <Text testID="roster-account-badge" style={[styles.accountCount, { backgroundColor: theme.colors.ink, color: theme.colors.canvas }]}>
                {formatFloatingButtonBadgeCount(accountBadge.count)}
              </Text>
            ) : null}
          </Pressable>
        ) : <FloatingButton
          testID="roster-account"
          icon={UserRound}
          badge={accountBadge}
          accessibilityLabel={t('Account settings')}
          onPress={onOpenAccount}
        />}
        {selected && filters ? (
          <Pressable testID="inbox-clear-agent" accessibilityRole="button"
            accessibilityLabel={[agentFilterLabel(selected), t('Show all chats')].join(', ')}
            onPress={() => filters.onSelectAgent(null)}
            style={({ pressed }) => [styles.clearFilter, pressed && { opacity: 0.72 }]}>
            <Text numberOfLines={1} ellipsizeMode="middle" maxFontSizeMultiplier={1.25}
              style={[styles.filterName, { color: theme.colors.ink }]}>
              {selected.row.avatarName || selected.row.name}
            </Text>
            {selected.row.agentNumber ? <Text numberOfLines={1} maxFontSizeMultiplier={1.25}
              style={[styles.filterNumber, { color: theme.colors.ink }]}>#{selected.row.agentNumber}</Text> : null}
            <X size={IconSize.sm} color={theme.colors.inkSecondary} />
          </Pressable>
        ) : null}
        {showProEntry && onOpenPro && roomForPro && (!selected || statusWidth >= ControlSize.settingsRow * 2 + proWidth) ? (
          <ProEntryButton
            testID="roster-pro"
            besideBrand={chats}
            label={t('Pro', { ns: 'config' })}
            accessibilityLabel={t('View Pro', { ns: 'common' })}
            onPress={onOpenPro}
          />
        ) : null}
      </View>
      {/* Connection state sits in the spare width, trailing against Search
          (owner feedback 2026-09-19: a centred capsule floated between the
          groups); it never pushes the list. */}
      <View testID="roster-header-status" pointerEvents="box-none" style={[styles.headerStatusSlot, (chats && !status || statusWidth < ControlSize.settingsRow * 3) && styles.compactSlot]}>
        {status}
      </View>
      <View style={styles.headerActions}>
        <FloatingButton
          testID="roster-search"
          icon={Search}
          accessibilityLabel={t('Search')}
          onPress={onSearch}
        />
        {filters ? (
          <FloatingButton testID="inbox-agents" icon={chats ? MonitorSmartphone : ArrowLeft}
            accessibilityLabel={chats ? t('Agents') : t('Show all chats')}
            onPress={() => filters.onChange(chats ? 'agents' : 'chats')} />
        ) : null}
        {onCompose ? <FloatingButton testID="roster-compose" appearance="ink" icon={SquarePen}
          accessibilityLabel={t('New session')} onPress={onCompose} /> : null}
      </View>
      {!status && !chats && !filters ? <Text testID="roster-title" accessibilityRole="header" pointerEvents="none" numberOfLines={1}
        style={[styles.headerTitle, { color: theme.colors.ink }]}>{t('Agents')}</Text> : null}
    </View>
  );
}

function RosterLoading({ connecting = false, phase = 'wait' }: { connecting?: boolean; phase?: 'wait' | 'ready' }): React.JSX.Element {
  const { t } = useTranslation('common');
  // The exit keeps the last stage label's line rather than switching copy, so the cat does not jump as the rows arrive.
  const message = useRef('');
  if (phase === 'wait') message.current = connecting ? t('Connecting') : t('Loading agents');
  return <LoadingState testID="roster-loading" message={message.current} pose="connecting" phase={phase} />;
}

/**
 * Connection state in the header centre. The slot is narrow (account, Pro and
 * search share the row), so the capsule carries the glyph plus one action
 * word; the full status stays in the accessibility label.
 */
function RosterConnectionStatus({
  state,
  showOfflineBanner,
  recovering,
  showErrorBanner,
  rosterError,
  onRefresh,
  onReconnect,
}: Pick<
  RosterViewProps,
  | 'state'
  | 'recovering'
  | 'showOfflineBanner'
  | 'showErrorBanner'
  | 'rosterError'
  | 'onRefresh'
  | 'onReconnect'
>): React.JSX.Element | null {
  const { t } = useTranslation('common');
  const offline = showOfflineBanner ?? state === 'offline';
  const error = showErrorBanner ?? state === 'error';
  const reconnect = () => { void (onReconnect ?? onRefresh)(); };

  if (recovering) {
    return (
      <ConnectionStatusPill
        testID="roster-reconnecting"
        placement="inline"
        status="reconnecting"
        message={t('Reconnecting…')}
      />
    );
  }
  if (offline) {
    return (
      <ConnectionStatusPill
        testID="roster-offline-banner"
        placement="inline"
        status="offline"
        actionLabel={t('Reconnect')}
        accessibilityLabel={`${t('Offline · reconnecting')}, ${t('Reconnect')}`}
        onAction={reconnect}
      />
    );
  }
  if (error) {
    return (
      <ConnectionStatusPill
        testID="roster-error-banner"
        placement="inline"
        status="error"
        actionLabel={t(rosterError ? 'Retry list' : 'Retry')}
        accessibilityLabel={rosterError ? t('Retry list') : `${t('Connection unavailable')}, ${t('Retry')}`}
        onAction={reconnect}
      />
    );
  }
  return null;
}

function RosterBanners({
  state,
  graceBanner,
  onGraceAction,
  onOpenPro,
}: Pick<
  RosterViewProps,
  | 'state'
  | 'graceBanner'
  | 'onGraceAction'
  | 'onOpenPro'
>): React.JSX.Element | null {
  const { t } = useTranslation('common');
  const permission = state === 'permission';

  if (!graceBanner && !permission) return null;

  return (
    <View testID="roster-banners" style={styles.banners}>
      {graceBanner ? (
        <Banner
          testID="roster-grace-banner"
          message={graceBanner.message}
          actionLabel={graceBanner.actionLabel}
          onAction={onGraceAction}
        />
      ) : null}
      {permission ? (
        <Banner
          testID="roster-permission-banner"
          message={t('Pro unlocks this agent')}
          actionLabel={t('View Pro')}
          onAction={onOpenPro}
        />
      ) : null}
    </View>
  );
}

export function RosterView({
  selectedThread,
  connectionFailure,
  state,
  connecting = false,
  rows,
  filters,
  activeConnectionId,
  liveConnectionIds,
  refreshing = false,
  graceBanner,
  accountBadge,
  showProEntry = false,
  showOfflineBanner,
  recovering,
  showErrorBanner,
  rosterError,
  onReviewInteraction,
  onCompose,
  onOpenAccount,
  onSearch,
  onAdd,
  onOpenRow,
  onOpenLockedRow,
  onLongPressRow,
  rowSwipeActions,
  onRefresh,
  onReconnect,
  onGraceAction,
  onOpenPro,
}: RosterViewProps): React.JSX.Element {
  const { t, i18n } = useTranslation('common');
  const locale = i18n?.resolvedLanguage;
  const { dismissRoster, paneWidth } = useWorkspaceLayout();
  const { theme } = useAppTheme();
  const insets = useSafeAreaInsets();
  const swipeGroup = useSwipeableRowGroup();
  const tab = filters?.active ?? 'agents';
  const chats = tab !== 'agents';
  const showSource = filters?.showSource === true;
  const showStatus = Boolean(recovering || (showOfflineBanner ?? state === 'offline') || (showErrorBanner ?? state === 'error'));
  const canvas = chats ? theme.colors.canvasGrouped : theme.colors.canvas;
  const { fixed, scrollEnd } = scrollInsets(insets.bottom);
  const viewport = useMemo(() => ({ marginBottom: fixed }), [fixed]);
  const contentInsets = useMemo(() => ({
    paddingTop: insets.top + ControlSize.floatingButton + Space.xl,
    paddingBottom: scrollEnd + (chats ? 0 : FLOATING_PRIMARY_BUTTON_SIZE + Space.lg),
  }), [chats, scrollEnd, insets.top]);
  const headerInsets = useMemo(() => ({
    paddingTop: insets.top + Space.sm,
    paddingBottom: Space.sm,
  }), [insets.top]);
  const translateRelativeTime = useCallback<RelativeTimeTranslator>((key, count) => {
    switch (key) {
      case 'just now':
        return t('just now');
      case '{{count}}m ago':
        return t('{{count}}m ago', { count });
      case '{{count}}h ago':
        return t('{{count}}h ago', { count });
      case 'Yesterday':
        return t('Yesterday');
      case '{{count}}d ago':
        return t('{{count}}d ago', { count });
      case '{{count}}w ago':
        return t('{{count}}w ago', { count });
      case '{{count}}mo ago':
        return t('{{count}}mo ago', { count });
    }
  }, [t]);
  // A roster that mixes backends marks each Agent's own avatar with its product (owner decision 2026-09-27).
  const backendMarks = useMemo(() => resolveRosterBackendMarks(rows), [rows]);
  const draftRows = useMemo(() => new Set(filters?.drafts), [filters?.drafts]);
  const draft = useMemo(() => draftCopy(t), [t]);
  const visibleRows = filters && tab !== 'agents'
    ? tab === 'drafts' ? filters.drafts ?? [] : filters.inbox[tab]
    : rows;
  const firstAfterPins = tab === 'chats' && visibleRows[0]?.sessionPinned
    ? visibleRows.find(row => !row.sessionPinned)?.key : undefined;
  const renderRow = useCallback<ListRenderItem<RosterDisplayRow>>(({ item }) => {
    const activeConnectionOffline = item.connectionId === activeConnectionId
      && (showOfflineBanner ?? state === 'offline');
    const live = liveConnectionIds?.has(item.connectionId) === true;
    const open = item.locked ? onOpenLockedRow : onOpenRow;
    const timestamp = item.lastActivityAt;
    const conversation = item.kind === 'conversation';
    const timeLabel = conversation && timestamp && localDayNumber(timestamp) === localDayNumber(Date.now())
      ? formatThreadClockTime(timestamp, locale)
      : relativeTime(timestamp, translateRelativeTime);
    // A conversation shown on home reads as in the Session Panel: scheduled runs lose the Gateway's
    // English `Automation:` prefix and an untitled conversation never shows its internal key.
    const cronName = item.kind === 'pinned_session' && item.sessionKind === 'cron' ? cronSessionName(item.name) : '';
    const name = item.kind === 'agent' ? item.name
      : item.sessionKind === 'cron' ? (cronName ? t('Scheduled task: {{name}}', { name: cronName }) : t('Scheduled task'))
        : item.name === item.sessionKey ? t('New session') : item.name;
    const recipient = item.kind === 'agent' && item.agentNumber ? '#' + item.agentNumber : item.recipient;
    const draftLabel = conversation && item.canCompose && draftRows.has(item) ? draft.label : undefined;
    const preview = conversation ? formatPreviewLine(item.preview) : item.preview;
    const attention = item.attention === 'input' ? t('Agent needs your input', { ns: 'chat' })
      : item.attention === 'approval' ? t('Needs attention') : null;
    const activity = !item.working ? null : item.activity === 'thinking' ? t('Thinking…', { ns: 'chat' })
      : item.activity === 'tool' ? t('Using tool', { ns: 'chat' }) : t('Working');
    const status = activeConnectionOffline ? null
      : attention && (conversation || item.working || item.attention === 'input') ? attention
        : activity;
    // The same product can name the Agent, the connection and the badge.
    // Keep numbers, statuses and previews separate from the spoken source.
    const source = new Set(item.sourceNames);
    const product = backendMarks && rosterBackendAccessibilityName(item);
    if (product) source.add(product);
    source.delete(name);
    if (recipient && item.avatarName) source.delete(item.avatarName);
    const label = [
      name,
      recipient,
      draftLabel,
      conversation && item.sessionPinned ? t('Pinned') : null,
      [...source].join(' · '),
      live ? t('Connected', { ns: 'settings' }) : null,
      timeLabel,
      item.cached && item.syncedAt ? `${t('Last synced')} ${relativeTime(item.syncedAt, translateRelativeTime)}` : null,
      attention ?? (item.working ? t('Working') : null),
      item.unreadCount > 0 ? t('Unread messages') : null,
      conversation && !item.locked && !status ? preview?.slice(0, 140) : null,
    ].filter(Boolean).join(', ');
    const row = (
      <RosterRow
        testID={`roster-row-${item.key}`}
        selected={selectedThread?.connectionId === item.connectionId
          && selectedThread.agentId === item.agentId && selectedThread.sessionKey === item.sessionKey}
        agentId={item.agentId}
        name={name}
        recipient={recipient}
        compact={conversation}
        context={conversation && !showSource ? undefined : item.sourceNames?.join(' · ')}
        avatarName={item.avatarName}
        emoji={item.emoji}
        avatarUrl={item.avatarUrl}
        draftLabel={draftLabel}
        preview={status || preview || (draftLabel ? draft.resume : t('No activity yet'))}
        pinned={conversation ? item.sessionPinned : item.kind === 'agent' && item.agentPinned}
        platform={item.backendKind}
        platformBadge={backendMarks && item.kind !== 'pinned_session'}
        sessionIcon={item.kind === 'pinned_session' && item.sessionKind ? resolveSessionTileIcon({
          kind: item.sessionKind,
          channel: item.sessionChannel,
          project: item.sessionProject,
        }) : undefined}
        avatarStatus={activeConnectionOffline ? 'offline' : item.working && item.attention !== 'input' && item.attention !== 'approval' ? 'working' : 'idle'}
        timeLabel={timeLabel}
        unreadCount={item.unreadCount}
        unreadIndicator="dot"
        attention={item.attention !== null}
        attentionTone={conversation ? 'ink' : 'bad'}
        cached={item.cached}
        locked={item.locked}
        live={live && !conversation}
        accessibilityLabel={label}
        onPress={() => { dismissRoster?.(); open(item); }}
        {...(!conversation && onLongPressRow ? { onLongPress: () => onLongPressRow(item) } : {})}
      />
    );
    if (conversation) {
      if (item.key !== firstAfterPins) return row;
      return <>
        <View testID="inbox-pin-divider" style={[styles.pinDivider, { backgroundColor: theme.colors.line }]} />
        {row}
      </>;
    }
    const swipeActions = rowSwipeActions?.(item) ?? [];
    if (swipeActions.length === 0) return row;
    return (
      <SwipeableRow
        rowKey={item.key}
        testID={`roster-swipe-${item.key}`}
        actions={swipeActions}
        group={swipeGroup}
      >
        {row}
      </SwipeableRow>
    );
  }, [
    activeConnectionId,
    backendMarks,
    draft,
    draftRows,
    firstAfterPins,
    locale,
    theme.colors.line,
    liveConnectionIds,
    selectedThread,
    showSource,
    dismissRoster,
    onLongPressRow,
    onOpenLockedRow,
    onOpenRow,
    rowSwipeActions,
    showOfflineBanner,
    recovering,
    state,
    swipeGroup,
    t,
    translateRelativeTime,
  ]);

  // The first roster waits under one mounted loader that fades away at once as the rows arrive.
  const rosterLoading = !(connectionFailure && rows.length === 0) && (state === 'loading' || (rows.length === 0 && recovering === true));
  const loaderPhase = useLoadingHandoff(rosterLoading, rows.length > 0);

  return (
    <View testID="roster-screen" onTouchStart={onReviewInteraction} style={[styles.screen, { backgroundColor: canvas }]}>
      <View style={[styles.header, headerInsets, { backgroundColor: canvas }]}>
        <RosterHeader
          filters={filters}
          accountBadge={accountBadge}
          showProEntry={showProEntry}
          onCompose={onCompose}
          status={showStatus ? (
            <RosterConnectionStatus
              state={state}
              recovering={recovering}
              showOfflineBanner={showOfflineBanner}
              showErrorBanner={showErrorBanner}
              rosterError={rosterError}
              onRefresh={onRefresh}
              onReconnect={onReconnect}
            />
          ) : undefined}
          onOpenAccount={onOpenAccount}
          onOpenPro={onOpenPro}
          onSearch={onSearch}
        />
      </View>
      {connectionFailure && rows.length === 0 ? (
        <View style={[styles.list, viewport, contentInsets]}><ConnectionUnavailable {...connectionFailure} testID="roster-connection-unavailable" /></View>
      ) : rosterLoading ? (
        <View style={styles.list} />
      ) : (
        <FlatList
          testID="roster-list"
          style={viewport}
          key={tab}
          data={visibleRows}
          keyExtractor={(item) => item.key}
          renderItem={renderRow}
          onScrollBeginDrag={swipeGroup.closeAll}
          automaticallyAdjustContentInsets={false}
          contentInsetAdjustmentBehavior="never"
          contentContainerStyle={[
            styles.listContent,
            contentInsets,
            rows.length === 0 ? styles.emptyContent : null,
          ]}
          ListHeaderComponent={(
            <>
              {filters && chats ? (
                <InboxFilters {...filters} recovering={showStatus} onOpenRequest={(item) => {
                  dismissRoster?.();
                  onOpenRow(item);
                }} />
              ) : null}
              {connectionFailure ? <ConnectionUnavailable {...connectionFailure} compact testID="roster-connection-unavailable" /> : null}
              <RosterBanners
                state={state}
                graceBanner={graceBanner}
                onGraceAction={onGraceAction}
                onOpenPro={onOpenPro}
              />
            </>
          )}
          ListFooterComponent={tab === 'drafts' && filters?.inbox.chats.some(row => row.cached && !row.locked) ? (
            <Text testID="inbox-draft-scope" style={[styles.emptyText, styles.draftScope, { color: theme.colors.inkSecondary }]}>
              {t('Only online chats you can write in are shown. To check another chat for drafts, open it from “{{tab}}”.', {
                ns: 'chat', tab: t('All'),
              })}
            </Text>
          ) : null}
          ListEmptyComponent={(
            <Text testID="roster-empty" style={[styles.emptyText, { color: theme.colors.inkSecondary }]}>
              {tab === 'needs' ? t('No requests to display') : tab === 'working' ? t('No active chats to display')
                : tab === 'updates' ? t('No unread chats') : t('No agents on this connection')}
            </Text>
          )}
          refreshControl={(
            <RefreshControl
              testID="roster-refresh-control"
              refreshing={refreshing}
              progressViewOffset={contentInsets.paddingTop}
              tintColor={theme.colors.inkSecondary}
              colors={[theme.colors.inkSecondary]}
              onRefresh={() => { void onRefresh(); }}
            />
          )}
          showsVerticalScrollIndicator={false}
        />
      )}
      {loaderPhase ? (
        <View pointerEvents={loaderPhase === 'ready' ? 'none' : 'box-none'} style={[StyleSheet.absoluteFill, viewport, contentInsets]}>
          <RosterLoading connecting={connecting} phase={loaderPhase} />
        </View>
      ) : null}
      {!chats ? <FloatingButton
        testID="roster-add"
        icon={Plus}
        size="primary"
        appearance="ink"
        accessibilityLabel={t('Add Connection', { ns: 'config' })}
        onPress={onAdd}
        style={[styles.addButton, {
          right: paneWidth === undefined ? insets.right + Space.xl : undefined,
          end: paneWidth !== undefined ? Space.xl : undefined,
          bottom: insets.bottom + Space.xl,
        }]}
      /> : null}
    </View>
  );
}

export function RosterScreen(props: RosterScreenProps): React.JSX.Element {
  return <RosterController {...props}>{(viewProps) => <RosterView {...viewProps} />}</RosterController>;
}

// Keep tasks and their sheets alive while the workspace moves the list between hosts.
export function RosterController({
  children,
  presentation = 'page',
  selectedThread,
  onManageActiveConnection,
  pinnedSessionKeys,
  agentPreferences,
  canAccessAgent,
  canCreateAgent = false,
  addConnectionLocked = false,
  canRenamePinnedSession = false,
  graceBanner,
  isPro = false,
  sessionHistoryGraceActive = false,
  manualSessions,
  accountAttentionCount = 0,
  onReviewInteraction,
  onReviewBusyChange,
  onOpenAccount,
  onSearch,
  onAdd,
  onOpenRow,
  onOpenLockedRow,
  onLongPressRow,
  onChatCreated,
  onCreateAgent,
  onCreateAgentLocked,
  onToggleAgentPinned,
  onManageConnection,
  onRemoveConnection,
  onUnpinSession,
  onRenameSession,
  onGraceAction,
  onOpenPro,
}: RosterScreenProps & { children: (props: RosterViewProps) => React.ReactNode }): React.JSX.Element {
  const { t } = useTranslation(['common', 'chat', 'config']);
  const { theme } = useAppTheme();
  const connections = useConnections();
  const roster = useRoster();
  const [refreshing, setRefreshing] = useState(false);
  const reconnectInFlight = useRef(false);
  // A retry pressed on the unavailable card keeps that card, and every row under it, in place with a
  // spinner on its button until the attempt answers: removing it at once pulled the list up and pushed
  // it back down when the retry failed (owner rule 2026-09-29).
  const [heldFailure, setHeldFailure] = useState<Readonly<{ connectionId: string; failure: ConnectionUnavailableProps }> | null>(null);
  const [addVisible, setAddVisible] = useState(false);
  const [composing, setComposing] = useState<typeof connections.activeAdapter>(null);
  const targets = useMemo(
    () => onChatCreated && canAccessAgent ? chatTargets(connections, canAccessAgent) : [],
    [connections, canAccessAgent, onChatCreated],
  );
  const canCompose = Boolean(targets.length && onChatCreated && canAccessAgent);
  useEffect(() => {
    if (composing && (!canCompose || composing !== connections.activeAdapter)) setComposing(null);
  }, [composing, canCompose, connections.activeAdapter]);
  const afterAddCloseRef = useRef<(() => void) | undefined>(undefined);
  const [actionRow, setActionRow] = useState<RosterDisplayRow | null>(null);
  const [removeRow, setRemoveRow] = useState<RosterDisplayRow | null>(null);
  const [renameRow, setRenameRow] = useState<RosterDisplayRow | null>(null);
  useEffect(() => {
    if (refreshing || composing || addVisible || actionRow || removeRow || renameRow) onReviewInteraction?.();
  }, [refreshing, composing, addVisible, actionRow, removeRow, renameRow, onReviewInteraction]);
  const reviewBusy = Boolean(refreshing || composing || addVisible || actionRow || removeRow || renameRow);
  // A persistent task may already be open when navigation creates a new review opportunity.
  useEffect(() => {
    onReviewBusyChange?.(reviewBusy);
    return () => onReviewBusyChange?.(false);
  }, [reviewBusy, onReviewBusyChange]);
  const rows = useMemo(() => buildRosterRows(roster, {
    runActivities: connections.runActivities,
    ...(pinnedSessionKeys ? { pinnedSessionKeys } : {}),
    ...(agentPreferences ? { agentPreferences } : {}),
    ...(canAccessAgent ? { canAccessAgent } : {}),
  }), [agentPreferences, canAccessAgent, pinnedSessionKeys, roster, connections.runActivities]);
  // The controller survives iPad host changes. An empty installation still lands on Agents.
  const [tab, setTab] = useState<InboxTab>('chats');
  const [agentFilter, selectAgent] = useState<string | null>(null);
  const [showSource, setShowSource] = useState(false);
  const { readyConnectionId, chat, questions, approvals, nativeBranch, watched } = inboxSources(connections);
  const inbox = useMemo(() => buildInbox(roster, {
    pinnedSessionKeys,
    readyConnectionId,
    canAccessAgent,
    runActivities: connections.runActivities,
    fullHistory: isPro || sessionHistoryGraceActive,
    manualSessions,
    chat, questions, approvals, nativeBranch, watched,
  }), [roster, pinnedSessionKeys, readyConnectionId, canAccessAgent, connections.runActivities, isPro, sessionHistoryGraceActive, manualSessions,
    chat, questions, approvals, nativeBranch, watched]);
  const watchedConnectionIds = useMemo(() => watched?.map((item) => item.connectionId) ?? [], [watched]);
  // The butler speaks for every computer connected right now, whatever filter is on.
  const butler = useMemo(() => buildButler(inbox, rows, (connectionId) => (
    connectionId === readyConnectionId || watchedConnectionIds.includes(connectionId)
  )), [inbox, rows, readyConnectionId, watchedConnectionIds]);
  const agents = useMemo(() => inboxAgents(inbox), [inbox]);
  const selectedAgent = agents.length > 1 ? agents.find((entry) => entry.key === agentFilter) : undefined;
  const scoped = useMemo(() => scopeInbox(inbox, selectedAgent?.key ?? null), [inbox, selectedAgent]);
  const hasDraft = useComposerDraftPresence(inbox.chats.some(row => row.canCompose));
  const drafts = useMemo(() => hasDraft ? scoped.chats.filter(hasDraft) : [], [hasDraft, scoped.chats]);
  const active = (tab === 'needs' && !inbox.needs.length) || (tab === 'drafts' && !drafts.length) ? 'chats' : tab;
  useEffect(() => {
    if (tab !== active) setTab(active);
    if (agentFilter && !selectedAgent) selectAgent(null);
  }, [active, tab, agentFilter, selectedAgent]);
  const allRowsLocked = rows.length > 0 && rows.every((row) => row.locked);
  const state = resolveRosterPageState({
    initialized: connections.initialized,
    connectionCount: connections.connections.length,
    rowCount: rows.length,
    activeState: connections.activeState,
    hasError: connections.error !== null,
    allRowsLocked,
    awaitingRoster: connections.activeConnectionId !== null
      && !roster.some((group) => group.connection.id === connections.activeConnectionId && group.source === 'live'),
  });
  const offline = !connections.recovering && (connections.recoveryFailed || connections.activeState === 'offline'
    || connections.activeState === 'reconnecting');
  const liveConnectionIds = useMemo(() => resolveRosterLiveConnectionIds({
    rows,
    activeConnectionId: connections.activeConnectionId,
    activeState: connections.activeState,
    recovering: connections.recovering === true,
    offline,
    watchedConnectionIds,
  }), [rows, connections.activeConnectionId, connections.activeState, connections.recovering, offline, watchedConnectionIds]);
  const activeConnection = connections.connections.find((item) => item.id === connections.activeConnectionId);
  const connectionError = connections.error
    && (connections.error.operation === 'connect' || connections.error.operation === 'probe')
    && (!connections.error.connectionId || connections.error.connectionId === connections.activeConnectionId);
  const accountBadge = resolveAccountBadge(accountAttentionCount);
  const refresh = useCallback(async () => {
    if (refreshing) return;
    setRefreshing(true);
    const coordinator = getConnectionRuntime();
    try {
      await Promise.all([
        coordinator.refreshRoster(),
        coordinator.probeActive(),
      ]);
    } finally {
      setRefreshing(false);
    }
  }, [refreshing]);

  const reconnect = useCallback(async () => {
    const connectionId = connections.activeConnectionId;
    if (!connectionId || reconnectInFlight.current) return;
    reconnectInFlight.current = true;
    try {
      if (connections.error?.operation === 'roster' && connections.activeState === 'ready') {
        await getConnectionRuntime().refreshRoster();
        return;
      }
      // A button retry is not a pull gesture. The runtime owns recovery UI and
      // opens a fresh socket without expanding iOS RefreshControl's top inset.
      await getConnectionRuntime().reconnectConnection(connectionId);
    } catch {
      // ConnectionRuntime publishes the actionable error; keep the retry usable.
    } finally {
      reconnectInFlight.current = false;
    }
  }, [connections.activeConnectionId, connections.activeState, connections.error?.operation]);

  const pausedActive = activeConnection ? connections.pausedConnectionIds?.includes(activeConnection.id) === true : false;
  const connectionFailure: ConnectionUnavailableProps | undefined = !connections.recovering && !connections.switching && activeConnection
    && (offline || connectionError) ? {
      name: activeConnection.label,
      lastReadyAt: connections.connectionDetails[activeConnection.id]?.lastReadyAt,
      message: pausedActive ? t('Connection paused', { ns: 'config' }) : undefined,
      actionLabel: pausedActive ? t('Resume connection', { ns: 'config' }) : undefined,
      onRetry: () => {
        const connectionId = activeConnection.id;
        if (reconnectInFlight.current) return;
        setHeldFailure({ connectionId, failure: connectionFailure! });
        void reconnect().finally(() => setHeldFailure((held) => (held?.connectionId === connectionId ? null : held)));
      },
      onManage: onManageActiveConnection ? () => onManageActiveConnection(activeConnection.id) : undefined,
    } : undefined;
  const heldForActive = heldFailure && heldFailure.connectionId === connections.activeConnectionId ? heldFailure.failure : undefined;
  const shownFailure = connectionFailure ?? heldForActive;

  const addActions = useMemo(
    () => assembleRosterAddActions({ canCreateAgent: canCreateAgent && Boolean(onCreateAgent) }),
    [canCreateAgent, onCreateAgent],
  );
  const canRenameRow = useCallback((row: RosterDisplayRow) => canRenamePinnedSession
    && row.connectionId === connections.activeConnectionId
    && Boolean(onRenameSession), [canRenamePinnedSession, connections.activeConnectionId, onRenameSession]);
  const rowActions = useMemo(() => {
    if (!actionRow) return [];
    const group = roster.find((item) => item.connection.id === actionRow.connectionId);
    return assembleRosterRowActions({
      row: actionRow,
      connectionAgentCount: group?.agents.length ?? 0,
      canRenameSession: canRenameRow(actionRow),
    });
  }, [actionRow, canRenameRow, roster]);
  const closeLabel = t('Close', { ns: 'common' });
  const activeConnectionLabel = useMemo(() => {
    const group = roster.find((item) => item.connection.id === connections.activeConnectionId);
    const label = group?.connection.label.trim() ?? '';
    return label.length > 0 ? label : null;
  }, [connections.activeConnectionId, roster]);
  const rowActionLabel = useCallback((action: string) => {
    switch (action as RosterRowAction) {
      case 'pin_agent': return t('Pin Agent', { ns: 'common' });
      case 'unpin_agent': return t('Unpin Agent', { ns: 'common' });
      case 'manage_connection': return t('Manage connection', { ns: 'config' });
      case 'remove_connection': return t('Remove connection', { ns: 'config' });
      case 'unpin_session': return t('Hide from home', { ns: 'common' });
      default: return t('Rename', { ns: 'common' });
    }
  }, [t]);
  const handleAddAction = useCallback((action: RosterAddAction) => {
    setAddVisible(false);
    if (action === 'add_connection') {
      afterAddCloseRef.current = onAdd;
      return;
    }
    if (!isPro) {
      afterAddCloseRef.current = onCreateAgentLocked ?? onOpenPro;
      return;
    }
    afterAddCloseRef.current = onCreateAgent;
  }, [isPro, onAdd, onCreateAgent, onCreateAgentLocked, onOpenPro]);
  const handleLongPressRow = useCallback((row: RosterDisplayRow) => {
    onLongPressRow?.(row);
    setActionRow(row);
  }, [onLongPressRow]);
  // The long-press menu and the swipe tray share one dispatcher so they never diverge.
  const performRowAction = useCallback((row: RosterDisplayRow, action: RosterRowAction) => {
    if (action === 'remove_connection') {
      setRemoveRow(row);
      return;
    }
    if (action === 'rename_session') {
      setRenameRow(row);
      return;
    }
    if (action === 'manage_connection') {
      onManageConnection?.(row);
      return;
    }
    const run = action === 'pin_agent' || action === 'unpin_agent'
      ? onToggleAgentPinned
      : onUnpinSession;
    if (run) void Promise.resolve(run(row)).catch(() => undefined);
  }, [onManageConnection, onToggleAgentPinned, onUnpinSession]);
  const handleRowAction = useCallback((value: string) => {
    const row = actionRow;
    if (!row) return;
    setActionRow(null);
    performRowAction(row, value as RosterRowAction);
  }, [actionRow, performRowAction]);
  const rowSwipeActions = useCallback((row: RosterDisplayRow): ReadonlyArray<SwipeableRowAction> => (
    assembleRosterSwipeActions({ row, canRenameSession: canRenameRow(row) }).map((action) => ({
      key: action,
      // A conversation is hidden from home, never unpinned: only Agents pin (owner decision 2026-09-27).
      icon: action === 'pin_agent' ? Pin
        : action === 'manage_connection' ? Settings2
          : action === 'rename_session' ? Pencil
            : action === 'unpin_session' ? EyeOff
              : PinOff,
      label: action === 'pin_agent' ? t('Pin', { ns: 'common' })
        : action === 'manage_connection' ? t('Manage', { ns: 'common' })
          : action === 'rename_session' ? t('Rename', { ns: 'common' })
            : action === 'unpin_session' ? t('Hide', { ns: 'common' })
              : t('Unpin', { ns: 'common' }),
      accessibilityLabel: rowActionLabel(action),
      onPress: () => performRowAction(row, action),
    }))
  ), [canRenameRow, performRowAction, rowActionLabel, t]);
  const submitRename = useCallback(async (title: string) => {
    if (!renameRow || !onRenameSession) return;
    await onRenameSession(renameRow, title);
  }, [onRenameSession, renameRow]);
  const removeConnectionName = removeRow
    ? roster.find((item) => item.connection.id === removeRow.connectionId)?.connection.label
      ?? removeRow.name
    : '';

  return (
    <>
      {children({
        onReviewInteraction,
        selectedThread: presentation === 'sidebar' ? selectedThread : undefined,
        connecting: connections.activeState === 'connecting' || connections.activeState === 'handshaking',
        connectionFailure: shownFailure ? { ...shownFailure, retrying: heldForActive !== undefined } : undefined,
        state,
        rows,
        filters: inbox.chats.length ? {
          inbox: scoped,
          drafts,
          butler,
          agents,
          selectedAgent,
          active,
          showSource,
          onSelectAgent: selectAgent,
          onToggleSource: () => setShowSource(value => !value),
          onChange: (next) => {
            if (next === 'agents' || next === 'needs') selectAgent(null);
            setTab(next);
          },
        } : undefined,
        activeConnectionId: connections.activeConnectionId,
        liveConnectionIds,
        refreshing,
        graceBanner,
        accountBadge,
        showProEntry: !isPro,
        recovering: connections.recovering,
        showOfflineBanner: offline,
        showErrorBanner: connections.error !== null && !offline,
        rosterError: connections.error?.operation === 'roster' && connections.activeState === 'ready',
        onOpenAccount,
        onSearch,
        onCompose: canCompose ? () => setComposing(connections.activeAdapter) : undefined,
        onAdd: () => addActions.length === 1 ? onAdd() : setAddVisible(true),
        onOpenRow,
        onOpenLockedRow,
        onLongPressRow: handleLongPressRow,
        rowSwipeActions,
        onRefresh: refresh,
        onReconnect: reconnect,
        onGraceAction,
        onOpenPro,
      })}
      {composing && composing === connections.activeAdapter && targets.length && onChatCreated && canAccessAgent ? (
        <NewChatSheet adapter={composing} targets={targets} roster={connections.roster} allowed={canAccessAgent}
          agentNumber={rosterAgentNumbers(roster)}
          onClose={() => setComposing(null)} onCreated={onChatCreated} />
      ) : null}
      <Sheet
        testID="roster-add-sheet"
        visible={addVisible}
        onAfterClose={() => {
          const action = afterAddCloseRef.current;
          afterAddCloseRef.current = undefined;
          action?.();
        }}
        onClose={() => setAddVisible(false)}
        closeAccessibilityLabel={closeLabel}
        title={t('Add', { ns: 'common' })}
        maxHeight="55%"
      >
        <RosterAddChoices
          actions={addActions}
          addConnectionLocked={addConnectionLocked}
          createAgentLocked={!isPro}
          connectionLabel={activeConnectionLabel}
          onPress={handleAddAction}
        />
      </Sheet>
      <Sheet
        testID="roster-row-actions"
        visible={actionRow !== null}
        onClose={() => setActionRow(null)}
        closeAccessibilityLabel={closeLabel}
        title={actionRow?.kind === 'pinned_session'
          ? t('Session actions', { ns: 'common' })
          : t('Agent actions', { ns: 'common' })}
        maxHeight="65%"
      >
        <ActionRows actions={rowActions} label={rowActionLabel} onPress={handleRowAction} />
      </Sheet>
      <RenameSheet
        testID="roster-rename"
        visible={renameRow !== null}
        value={renameRow?.name ?? ''}
        onClose={() => setRenameRow(null)}
        onSubmit={submitRename}
      />
      <ConfirmationModal
        testID="roster-remove-connection"
        visible={removeRow !== null}
        title={t('Remove connection', { ns: 'config' })}
        message={t('Are you sure you want to delete "{{name}}"?', {
          ns: 'config',
          name: removeConnectionName,
        })}
        cancelLabel={t('Cancel', { ns: 'common' })}
        confirmLabel={t('Remove', { ns: 'common' })}
        destructive
        onClose={() => setRemoveRow(null)}
        onConfirm={() => {
          const row = removeRow;
          setRemoveRow(null);
          if (row && onRemoveConnection) {
            void Promise.resolve(onRemoveConnection(row)).catch(() => undefined);
          }
        }}
      />
    </>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  addButton: {
    position: 'absolute',
  },
  header: {
    position: 'absolute',
    top: 0,
    right: 0,
    left: 0,
    zIndex: 1,
    paddingHorizontal: Space.lg,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  compactSlot: { paddingHorizontal: 0 },
  homeBrand: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    minHeight: ControlSize.floatingButton, minWidth: ControlSize.floatingButton,
    flexShrink: 1, gap: Space.sm,
  },
  wordmark: {
    flexShrink: 1, fontSize: FontSize.title, lineHeight: LineHeight.title, fontWeight: FontWeight.semibold,
  },
  clearFilter: {
    minHeight: ControlSize.floatingButton, minWidth: ControlSize.floatingButton,
    flexDirection: 'row', alignItems: 'center', flexShrink: 1, gap: Space.xs,
  },
  filterName: { flexShrink: 1, fontSize: FontSize.body, fontWeight: FontWeight.semibold, lineHeight: LineHeight.body },
  filterNumber: { fontSize: FontSize.secondary, lineHeight: LineHeight.secondary, fontWeight: FontWeight.semibold },
  accountCount: {
    fontSize: FontSize.secondary, fontWeight: FontWeight.semibold, lineHeight: LineHeight.secondary,
    borderRadius: Radius.full, minWidth: LineHeight.secondary, textAlign: 'center', overflow: 'hidden',
  },
  headerTitle: {
    position: 'absolute',
    left: ControlSize.floatingButton * 2 + Space.lg,
    right: ControlSize.floatingButton * 2 + Space.lg,
    textAlign: 'center',
    fontSize: FontSize.body,
    fontWeight: FontWeight.semibold,
    lineHeight: LineHeight.body,
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Space.xs,
  },
  headerStatusSlot: {
    flex: 1,
    minWidth: 0,
    alignItems: 'flex-end',
    justifyContent: 'center',
    paddingHorizontal: Space.sm,
  },
  accountActions: {
    flexShrink: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Space.sm,
  },
  list: {
    flex: 1,
  },
  pinDivider: {
    height: StyleSheet.hairlineWidth,
    marginHorizontal: Space.lg + Space.xs,
    marginVertical: Space.sm,
  },
  listContent: {
    flexGrow: 1,
  },
  emptyContent: {
    justifyContent: 'center',
  },
  draftScope: {
    paddingVertical: Space.md,
  },
  banners: {
    gap: Space.sm,
    paddingHorizontal: Space.lg,
    paddingBottom: Space.sm,
  },
  emptyText: {
    alignSelf: 'center',
    paddingHorizontal: Space.xl,
    fontSize: FontSize.secondary,
    lineHeight: LineHeight.secondary,
    fontWeight: FontWeight.regular,
    textAlign: 'center',
  },
  addChoices: {
    paddingHorizontal: Space.xl,
    gap: Space.sm,
  },
  // Action sheets are list sheets: plain rows on the 16-point body inset, like Commands.
  actionRows: {
    paddingHorizontal: Space.lg,
    paddingBottom: Space.lg,
  },
});
