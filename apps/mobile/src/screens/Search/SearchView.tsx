import { useWorkspaceLayout } from '../../navigation/workspace-context';
import React, { useMemo, useState } from 'react';
import { numberedAgent } from '../../chat/rosterLabels';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import {
  Archive,
  ChevronDown,
  Clock3,
  LockKeyhole,
  MessageSquare,
  MessagesSquare,
  Star,
} from 'lucide-react-native';
import { ChevronLeft } from '../../components/ui/DirectionalIcon';
import { useTranslation } from 'react-i18next';
import { KeyboardStickyView } from 'react-native-keyboard-controller';

import { AgentAvatar } from '../../components/ui/AgentAvatar';
import { Banner } from '../../components/ui/Banner';
import { CONNECTION_STATUS_FLOATING_CLEARANCE, ConnectionStatusPill } from '../../components/ui/ConnectionStatusPill';
import { FloatingButton } from '../../components/ui/FloatingButton';
import { SearchInput } from '../../components/ui/SearchInput';
import { scrollInsets } from '../../components/ui/scrollInsets';
import { SegmentedTabs } from '../../components/ui/SegmentedTabs';
import { Skeleton } from '../../components/ui/Skeleton';
import { useAppTheme } from '../../theme';
import type { CanonicalThemeColors } from '../../theme/theme';
import {
  ControlSize,
  FontSize,
  FontWeight,
  IconSize,
  LineHeight,
  Radius,
  Space,
} from '../../theme/tokens';
import { cronSessionName, relativeTime } from '../../utils/chat-message';
import { useRelativeTimeTranslator } from '../../hooks/useRelativeTimeTranslator';
import {
  SEARCH_FAVORITES_PREVIEW_LIMIT,
  shouldShowSearchFilters,
  splitHighlightSegments,
  type FavoriteSearchResult,
  type SearchFilter,
  type SearchPageState,
  type SearchResult,
  type SearchSection,
  type SearchSectionKind,
} from './model';

const SEARCH_SKELETON_KEYS = Object.freeze(['one', 'two', 'three', 'four', 'five']);

export type SearchViewProps = Readonly<{
  state: SearchPageState;
  query: string;
  filter: SearchFilter;
  sections: ReadonlyArray<SearchSection>;
  /** Listed under an empty query so saved messages stay reachable without a keyword. */
  favorites: ReadonlyArray<FavoriteSearchResult>;
  recentSearches: ReadonlyArray<string>;
  availableResultCount: number;
  errorCode?: string | null;
  /** The runtime's foreground grace window is open: show quiet reconnecting instead of offline. */
  reconnecting?: boolean;
  topInset: number;
  bottomInset: number;
  autoFocus?: boolean;
  onBack: () => void;
  onOpenArchives?: () => void;
  onChangeQuery: (query: string) => void;
  onChangeFilter: (filter: SearchFilter) => void;
  onSelectResult: (result: SearchResult) => void;
  onSelectRecent: (query: string) => void;
  onRetry?: () => void;
  onOpenPermission?: () => void;
}>;

function HighlightedText({
  value,
  query,
  style,
}: Readonly<{
  value: string;
  query: string;
  style: object;
}>): React.JSX.Element {
  const { theme } = useAppTheme();
  return (
    <Text style={style} numberOfLines={1}>
      {splitHighlightSegments(value, query).map((segment, index) => (
        <Text
          key={`${segment.text}:${index}`}
          style={segment.matched ? { color: theme.colors.accent, fontWeight: FontWeight.semibold } : undefined}
        >
          {segment.text}
        </Text>
      ))}
    </Text>
  );
}

function SearchResultLeading({ result }: Readonly<{ result: SearchResult }>): React.JSX.Element {
  const { theme } = useAppTheme();
  if (result.kind === 'agent') {
    return (
      <AgentAvatar
        testID={`search-avatar-${result.id}`}
        variant="sheet"
        agentId={result.agentId}
        name={result.title}
        emoji={result.emoji}
        avatarUrl={result.avatarUrl}
        platform={result.backendKind}
        status={result.lockedReason ? 'locked' : result.source === 'cache' ? 'offline' : 'idle'}
      />
    );
  }
  const Icon = result.kind === 'session'
    ? MessagesSquare
    : result.kind === 'favorite'
      ? Star
      : MessageSquare;
  return (
    <View style={[styles.resultIcon, { backgroundColor: theme.colors.surface }]}>
      <Icon size={IconSize.md} color={theme.colors.inkSecondary} strokeWidth={1.75} />
    </View>
  );
}

function displaySessionTitle(result: SearchResult, t: (key: string, options?: Record<string, unknown>) => string): string {
  if (result.title === result.sessionKey) return t('New session');
  if (!result.sessionKey.includes(':cron:')) return result.title;
  const name = cronSessionName(result.title);
  return name ? t('Scheduled task: {{name}}', { name }) : t('Scheduled task');
}

// Give the title and Agent the full row on a compact display at large
// text sizes. Subscribe once for the list.
function useStackedTime() {
  const { width, fontScale } = useWindowDimensions();
  const { paneWidth } = useWorkspaceLayout();
  return (paneWidth ?? width) < 320 * fontScale;
}

function SearchResultRow({
  result,
  query,
  stackTime,
  onPress,
}: Readonly<{
  result: SearchResult;
  query: string;
  stackTime: boolean;
  onPress: () => void;
}>): React.JSX.Element {
  const { t } = useTranslation('common');
  const translateRelativeTime = useRelativeTimeTranslator();
  const { theme } = useAppTheme();
  const themedStyles = useMemo(() => createThemedStyles(theme.colors), [theme.colors]);
  const fallbackTitle = result.kind === 'agent'
    ? t('Agent')
    : result.kind === 'session'
      ? t('Session')
      : result.kind === 'favorite'
        ? t('Favorite')
        : t('Message');
  const mainLabel = result.kind === 'agent' && result.mainSession ? t('Main session') : undefined;
  const match = result.lockedReason ? undefined : result.match;
  const conversation = result.kind === 'session' || result.kind === 'agent';
  const source = conversation && !(result.lockedReason && result.draft) ? result.subtitle : undefined;
  const secondary = conversation ? [mainLabel, source].filter(Boolean).join(' · ')
    : result.lockedReason || match ? undefined : result.text;
  // Session titles read as in the Session Panel and Thread header: a scheduled run drops the
  // Gateway's English `Automation:` prefix and an untitled session never shows its internal key.
  const title = result.kind === 'session' ? displaySessionTitle(result, t) : result.title;
  const agentContext = result.agentNumber && result.agentName && result.agentName !== title
    ? result.agentName : undefined;
  const spokenTitle = agentContext
    ? [title || fallbackTitle, numberedAgent(agentContext, result.agentNumber)].join(', ')
    : numberedAgent(title || fallbackTitle, result.agentNumber);
  // A search for Kite also finds "Seaside walk" whose only mention of Kite
  // is its subtitle. Read that visible source, never a hidden key or body.
  const spokenSource = source && source !== title && source !== agentContext
    && source !== result.sessionKey && source !== spokenTitle ? source : undefined;
  const spokenDetail = [mainLabel, spokenSource].filter(Boolean).join(' · ');
  const spokenMatch = match && match.before + match.hit + match.after;
  const time = result.updatedAt ? relativeTime(result.updatedAt, translateRelativeTime) : undefined;
  const detail = { color: theme.colors.inkSecondary };
  const tail = result.lockedReason || time ? (
    <View style={stackTime ? styles.timeBelow : styles.resultTail}>
      {result.lockedReason ? (
        <LockKeyhole
          testID={`search-result-lock-${result.id}`}
          size={IconSize.sm}
          color={theme.colors.inkSecondary}
          strokeWidth={1.75}
        />
      ) : null}
      {time ? (
        <Text numberOfLines={1} style={[styles.resultTime, { color: theme.colors.inkTertiary }]}>
          {time}
        </Text>
      ) : null}
    </View>
  ) : null;

  return (
    <Pressable
      testID={`search-result-${result.kind}-${result.id}`}
      accessibilityRole="button"
      accessibilityLabel={[spokenTitle, spokenDetail, spokenMatch].filter(Boolean).join(', ')}
      accessibilityValue={time ? { text: time } : undefined}
      accessibilityHint={result.lockedReason ? t('View Pro') : undefined}
      onPress={onPress}
      style={({ pressed }) => [styles.resultRow, pressed ? themedStyles.resultPressed : null]}
    >
      <SearchResultLeading result={result} />
      <View style={styles.resultCopy}>
        <View style={styles.titleLine}>
          <HighlightedText
            value={title || fallbackTitle}
            query={query}
            style={[styles.resultTitle, { color: theme.colors.ink }]}
          />
          {result.agentNumber && !agentContext ? (
            <Text numberOfLines={1} style={[styles.resultSubtitle, { color: theme.colors.inkSecondary }]}>
              #{result.agentNumber}
            </Text>
          ) : null}
        </View>
        {secondary || agentContext ? (
          <View style={styles.titleLine}>
            {agentContext ? (
              <>
                <Text numberOfLines={1} ellipsizeMode="middle"
                  style={[styles.resultSubtitle, styles.detail, secondary ? styles.context : null, { color: theme.colors.inkSecondary }]}>
                  {agentContext}
                </Text>
                <Text numberOfLines={1} style={[styles.resultSubtitle, { color: theme.colors.inkSecondary }]}>
                  #{result.agentNumber}
                </Text>
              </>
            ) : null}
            {secondary ? (
              <HighlightedText
                value={agentContext ? `· ${secondary}` : secondary}
                query={query}
                style={[styles.resultSubtitle, styles.detail, { color: theme.colors.inkSecondary }]}
              />
            ) : null}
          </View>
        ) : null}
        {match ? (
          <View style={styles.matchLine}>
            {match.before ? <Text numberOfLines={1} ellipsizeMode="head"
              style={[styles.resultSubtitle, styles.matchLead, detail]}>{match.before}</Text> : null}
            <Text numberOfLines={1} style={[styles.resultSubtitle, styles.matchHit, { color: theme.colors.accent }]}>
              {match.hit}
            </Text>
            {match.after ? <HighlightedText value={match.after} query={query}
              style={[styles.resultSubtitle, styles.matchTail, detail]} /> : null}
          </View>
        ) : null}
        {stackTime && tail}
      </View>
      {!stackTime && tail}
    </Pressable>
  );
}

function sectionLabel(
  section: SearchSectionKind,
  t: (key: string) => string,
): string {
  if (section === 'agents') return t('Agents');
  if (section === 'sessions') return t('Sessions');
  if (section === 'favorites') return t('Favorites');
  return t('Messages');
}

function SearchSections({
  sections,
  query,
  onSelectResult,
}: Pick<SearchViewProps, 'sections' | 'query' | 'onSelectResult'>): React.JSX.Element {
  const stackTime = useStackedTime();
  const { t } = useTranslation('common');
  const { theme } = useAppTheme();
  return (
    <View testID="search-sections" style={styles.sections}>
      {sections.map((section) => (
        <View key={section.kind} testID={`search-section-${section.kind}`} style={styles.section}>
          <Text style={[styles.sectionTitle, { color: theme.colors.inkSecondary }]}>
            {sectionLabel(section.kind, t)}
          </Text>
          {section.results.map((result) => (
            <SearchResultRow
              key={result.id}
              result={result}
              stackTime={stackTime}
              query={query}
              onPress={() => onSelectResult(result)}
            />
          ))}
        </View>
      ))}
    </View>
  );
}

function RecentSearches({
  searches,
  onSelect,
}: Readonly<{
  searches: ReadonlyArray<string>;
  onSelect: (query: string) => void;
}>): React.JSX.Element {
  const { t } = useTranslation('common');
  const { theme } = useAppTheme();
  const themedStyles = useMemo(() => createThemedStyles(theme.colors), [theme.colors]);
  return (
    <View testID="search-recent" style={styles.section}>
      <Text style={[styles.sectionTitle, { color: theme.colors.inkSecondary }]}>
        {t('Recent searches')}
      </Text>
      {searches.map((search) => (
        <Pressable
          key={search.toLocaleLowerCase()}
          testID={`search-recent-${search}`}
          accessibilityRole="button"
          accessibilityLabel={search}
          onPress={() => onSelect(search)}
          style={({ pressed }) => [styles.resultRow, pressed ? themedStyles.resultPressed : null]}
        >
          <View style={[styles.resultIcon, { backgroundColor: theme.colors.surface }]}>
            <Clock3 size={IconSize.md} color={theme.colors.inkSecondary} strokeWidth={1.75} />
          </View>
          <Text
            numberOfLines={1}
            style={[styles.recentText, { color: theme.colors.ink }]}
          >
            {search}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

/** Search is the only favorites browser: an empty query lists them, five first, the rest on one tap. */
function FavoritesBrowse({
  favorites,
  onSelectResult,
}: Readonly<{
  favorites: ReadonlyArray<FavoriteSearchResult>;
  onSelectResult: (result: SearchResult) => void;
}>): React.JSX.Element {
  const { t } = useTranslation('common');
  const { theme } = useAppTheme();
  const themedStyles = useMemo(() => createThemedStyles(theme.colors), [theme.colors]);
  const [expanded, setExpanded] = useState(false);
  const stackTime = useStackedTime();
  const visible = expanded ? favorites : favorites.slice(0, SEARCH_FAVORITES_PREVIEW_LIMIT);
  return (
    <View testID="search-favorites" style={styles.section}>
      <Text style={[styles.sectionTitle, { color: theme.colors.inkSecondary }]}>
        {t('Favorites')}
      </Text>
      {visible.map((favorite) => (
        <SearchResultRow
          key={favorite.id}
          result={favorite}
          stackTime={stackTime}
          query=""
          onPress={() => onSelectResult(favorite)}
        />
      ))}
      {visible.length < favorites.length ? (
        <Pressable
          testID="search-favorites-expand"
          accessibilityRole="button"
          accessibilityLabel={t('All {{count}} favorites', { count: favorites.length })}
          onPress={() => setExpanded(true)}
          style={({ pressed }) => [styles.resultRow, pressed ? themedStyles.resultPressed : null]}
        >
          <View style={styles.resultIcon} />
          <View style={styles.expandCopy}>
            <Text style={[styles.expandText, { color: theme.colors.inkSecondary }]}>
              {t('All {{count}} favorites', { count: favorites.length })}
            </Text>
            <ChevronDown size={IconSize.sm} color={theme.colors.inkTertiary} strokeWidth={1.75} />
          </View>
        </Pressable>
      ) : null}
    </View>
  );
}

function SearchLoading(): React.JSX.Element {
  const { t } = useTranslation('common');
  return (
    <View testID="search-loading" style={styles.loadingList}>
      {SEARCH_SKELETON_KEYS.map((key) => (
        <View key={key} style={styles.loadingRow}>
          <Skeleton
            accessibilityLabel={t('Loading search')}
            style={styles.loadingIcon}
          />
          <View style={styles.loadingCopy}>
            <Skeleton style={styles.loadingTitle} />
            <Skeleton style={styles.loadingSubtitle} />
          </View>
        </View>
      ))}
    </View>
  );
}

function hasSearchConnectionStatus(state: SearchViewProps['state']): boolean {
  return state === 'offline' || state === 'error';
}

/**
 * Search has no title slot to yield, so the capsule floats over the bottom of the results, the edge a
 * top-down list needs least; it used to lead the results and push them down on every reconnect (owner
 * request 2026-09-29). The permission banner stays a banner.
 */
function SearchConnectionStatus({
  state,
  errorCode,
  reconnecting,
  bottomInset,
  onRetry,
}: Pick<
  SearchViewProps,
  'state' | 'errorCode' | 'reconnecting' | 'bottomInset' | 'onRetry'
>): React.JSX.Element | null {
  const { t } = useTranslation('common');
  const dock = { bottom: bottomInset + Space.sm };
  if (state === 'offline' && reconnecting) {
    return (
      <ConnectionStatusPill
        testID="search-reconnecting"
        edge="bottom"
        status="reconnecting"
        message={t('Reconnecting…')}
        style={dock}
      />
    );
  }
  if (state === 'offline') {
    return (
      <ConnectionStatusPill
        testID="search-offline"
        edge="bottom"
        status="offline"
        message={t('Offline · showing cached results')}
        style={dock}
      />
    );
  }
  if (state === 'error') {
    return (
      <ConnectionStatusPill
        testID="search-error"
        edge="bottom"
        status="error"
        message={t('Search unavailable · {{code}}', { code: errorCode ?? 'network' })}
        actionLabel={onRetry ? t('Retry') : undefined}
        onAction={onRetry}
        style={dock}
      />
    );
  }
  return null;
}

function SearchStatusBanner({
  state,
  onOpenPermission,
}: Pick<
  SearchViewProps,
  'state' | 'onOpenPermission'
>): React.JSX.Element | null {
  const { t } = useTranslation('common');
  if (state === 'permission') {
    return (
      <Banner
        testID="search-permission"
        message={t('Search requires access')}
        actionLabel={onOpenPermission ? t('View Pro') : undefined}
        onAction={onOpenPermission}
      />
    );
  }
  return null;
}

export function SearchView({
  state,
  query,
  filter,
  sections,
  favorites,
  recentSearches,
  availableResultCount,
  errorCode,
  reconnecting = false,
  topInset,
  bottomInset,
  autoFocus = true,
  onBack,
  onOpenArchives,
  onChangeQuery,
  onChangeFilter,
  onSelectResult,
  onSelectRecent,
  onRetry,
  onOpenPermission,
}: SearchViewProps): React.JSX.Element {
  const { t } = useTranslation('common');
  const { theme } = useAppTheme();
  const filterTabs = useMemo(() => [
    { key: 'all' as const, label: t('All') },
    { key: 'messages' as const, label: t('Messages') },
    { key: 'favorites' as const, label: t('Favorites') },
  ], [t]);
  // While a status floats over the bottom, the results can still scroll their last row above it.
  const statusShown = hasSearchConnectionStatus(state);
  const { fixed, scrollEnd } = scrollInsets(bottomInset);
  const contentInsets = useMemo(() => ({
    paddingBottom: scrollEnd + (statusShown ? CONNECTION_STATUS_FLOATING_CLEARANCE : 0),
  }), [scrollEnd, statusShown]);
  const headerInsets = useMemo(() => ({ paddingTop: topInset + Space.sm }), [topInset]);
  const hasQuery = query.trim().length > 0;
  const showFilters = hasQuery && shouldShowSearchFilters(availableResultCount);
  const showContent = state !== 'loading' && state !== 'permission';
  const showNoResults = showContent
    && (hasQuery ? sections.length === 0 : recentSearches.length === 0 && favorites.length === 0);

  return (
    <View testID="search-view" style={[styles.screen, { backgroundColor: theme.colors.canvas }]}>
      <View testID="search-header" style={[styles.header, headerInsets]}>
        <FloatingButton
          testID="search-back"
          icon={ChevronLeft}
          appearance="plain"
          accessibilityLabel={t('Back')}
          onPress={onBack}
        />
        <SearchInput
          testID="search-input"
          style={styles.searchInput}
          appearance="quiet"
          autoFocus={autoFocus}
          value={query}
          onChangeText={onChangeQuery}
          placeholder={t('Agents, sessions, and messages')}
        />
        {onOpenArchives ? <FloatingButton icon={Archive} appearance="plain" accessibilityLabel={t('Saved conversations', { ns: 'chat' })} onPress={onOpenArchives} testID="search-archives" /> : null}
      </View>
      <View style={styles.results}>
        <ScrollView
          testID="search-scroll"
          style={{ marginBottom: fixed }}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={[styles.content, contentInsets]}
        >
          <SearchStatusBanner
            state={state}
            onOpenPermission={onOpenPermission}
          />
          {showFilters ? (
            <SegmentedTabs
              testID="search-filters"
              size="sm"
              tabs={filterTabs}
              active={filter}
              onSwitch={onChangeFilter}
            />
          ) : null}
          {state === 'loading' ? <SearchLoading /> : null}
          {showContent && !hasQuery && recentSearches.length > 0 ? (
            <RecentSearches searches={recentSearches} onSelect={onSelectRecent} />
          ) : null}
          {showContent && !hasQuery && favorites.length > 0 ? (
            <FavoritesBrowse favorites={favorites} onSelectResult={onSelectResult} />
          ) : null}
          {showContent && hasQuery && sections.length > 0 ? (
            <SearchSections
              sections={sections}
              query={query}
              onSelectResult={onSelectResult}
            />
          ) : null}
          {showNoResults ? (
            <Text
              testID="search-empty"
              style={[styles.emptyText, { color: theme.colors.inkSecondary }]}
            >
              {hasQuery
                ? t('No results')
                : t('Search agents, sessions, and messages from chats opened on this device')}
            </Text>
          ) : null}
        </ScrollView>
        {/* Rides above the keyboard while the field is focused; the bottom inset is already under it then. */}
        <KeyboardStickyView pointerEvents="box-none" style={StyleSheet.absoluteFill} offset={{ closed: 0, opened: bottomInset }}>
          <SearchConnectionStatus
            state={state}
            errorCode={errorCode}
            reconnecting={reconnecting}
            bottomInset={bottomInset}
            onRetry={onRetry}
          />
        </KeyboardStickyView>
      </View>
    </View>
  );
}

function createThemedStyles(colors: CanonicalThemeColors) {
  return StyleSheet.create({
    resultPressed: {
      backgroundColor: colors.surface,
    },
  });
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  results: {
    flex: 1,
  },
  header: {
    paddingHorizontal: Space.lg,
    paddingBottom: Space.sm,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Space.sm,
  },
  content: {
    flexGrow: 1,
    paddingHorizontal: Space.lg,
    paddingTop: Space.sm,
    gap: Space.lg,
  },
  searchInput: {
    flex: 1,
  },
  sections: {
    gap: Space.xl,
  },
  section: {
    gap: Space.xs,
  },
  sectionTitle: {
    paddingHorizontal: Space.md,
    fontSize: FontSize.secondary,
    lineHeight: LineHeight.secondary,
    fontWeight: FontWeight.semibold,
  },
  resultRow: {
    minHeight: ControlSize.settingsRow,
    paddingHorizontal: Space.md,
    paddingVertical: Space.sm,
    borderRadius: Radius.card,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Space.md,
  },
  resultIcon: {
    width: Space.xxl,
    height: Space.xxl,
    borderRadius: Radius.avatarSheet,
    alignItems: 'center',
    justifyContent: 'center',
  },
  resultCopy: {
    flex: 1,
    minWidth: 0,
  },
  titleLine: { flexDirection: 'row', gap: Space.xs, alignItems: 'center' },
  // Let the context shrink first, including at large text sizes. A long
  // preview or a namesake's number must not push the hit beyond the edge.
  matchLine: { flexDirection: 'row', alignItems: 'baseline' },
  matchLead: { flexShrink: 1, maxWidth: '54%' },
  matchHit: { maxWidth: '100%', fontWeight: FontWeight.semibold },
  matchTail: { flex: 1, minWidth: 0 },
  context: { maxWidth: '48%' },
  detail: { flexShrink: 1 },
  resultTitle: {
    flexShrink: 1,
    fontSize: FontSize.body,
    lineHeight: LineHeight.body,
    fontWeight: FontWeight.semibold,
  },
  resultSubtitle: {
    fontSize: FontSize.secondary,
    lineHeight: LineHeight.secondary,
    fontWeight: FontWeight.regular,
  },
  resultTail: {
    alignItems: 'flex-end',
    maxWidth: '32%',
    gap: Space.xs,
  },
  timeBelow: { flexDirection: 'row', alignItems: 'center', gap: Space.xs },
  resultTime: {
    flexShrink: 1,
    fontSize: FontSize.caption,
    lineHeight: LineHeight.caption,
    fontWeight: FontWeight.regular,
    fontVariant: ['tabular-nums'],
  },
  recentText: {
    flex: 1,
    fontSize: FontSize.body,
    lineHeight: LineHeight.body,
    fontWeight: FontWeight.regular,
  },
  expandCopy: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Space.xs,
  },
  expandText: {
    fontSize: FontSize.secondary,
    lineHeight: LineHeight.secondary,
    fontWeight: FontWeight.regular,
  },
  emptyText: {
    flex: 1,
    textAlign: 'center',
    textAlignVertical: 'center',
    paddingVertical: Space.xxl,
    fontSize: FontSize.secondary,
    lineHeight: LineHeight.secondary,
    fontWeight: FontWeight.regular,
  },
  loadingList: {
    gap: Space.sm,
  },
  loadingRow: {
    minHeight: ControlSize.settingsRow,
    paddingHorizontal: Space.md,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Space.md,
  },
  loadingIcon: {
    width: Space.xxl,
    height: Space.xxl,
    borderRadius: Radius.avatarSheet,
  },
  loadingCopy: {
    flex: 1,
    gap: Space.sm,
  },
  loadingTitle: {
    width: '42%',
  },
  loadingSubtitle: {
    width: '76%',
  },
});
