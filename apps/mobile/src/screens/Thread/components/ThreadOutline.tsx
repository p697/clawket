import React, { useMemo, useRef, useState } from 'react';
import { Keyboard, Pressable, StyleSheet, Text, View } from 'react-native';
import { BottomSheetFlatList, BottomSheetScrollView } from '@gorhom/bottom-sheet';
import { Bookmark, ChevronDown, ChevronUp, CornerDownLeft, MessageCircle, Search, X } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { EnrichedMarkdownText } from 'react-native-enriched-markdown';
import { chatMatchPosition, MAX_CHAT_QUERY_LENGTH } from '../../../chat/text-matches';
import { useChatPresentation, useConversationTheme } from '../../../components/chat/ChatPresentation';
import {
  CHAT_MARKDOWN_BREAK_STRATEGY,
  createChatMarkdownStyle,
  getChatMarkdownFlavor,
  openChatMarkdownLink,
} from '../../../components/chat/chatMarkdown';
import { useMarkdownSelectionMenu } from '../../../components/chat/useMarkdownSelectionMenu';
import { Button } from '../../../components/ui/Button';
import { ChevronLeft, ChevronRight } from '../../../components/ui/DirectionalIcon';
import { FloatingButton } from '../../../components/ui/FloatingButton';
import { SearchInput } from '../../../components/ui/SearchInput';
import { Sheet } from '../../../components/ui/Sheet';
import { SheetHeaderButton } from '../../../components/ui/SheetHeaderButton';
import { ControlSize, FontSize, FontWeight, IconSize, LineHeight, Radius, Space } from '../../../theme/tokens';
import type { ThreadTimelineItem } from '../model';
import {
  chatOutline, findOutline, outlineDestination, outlineExcerpt, type OutlineDestination, type OutlineResult, type OutlineSearch,
} from '../outline';

const SNAP_POINTS = ['62%', '92%'];

type Props = Readonly<{
  rows: readonly ThreadTimelineItem[];
  agent: string;
  initialQuery: string;
  onDone: (target?: OutlineDestination) => void;
}>;

// Mount for one specific route and presentation. A selected section opens in this sheet
// so native selection, reference links and the measured timeline stay intact underneath.
export function ThreadOutline({ rows, agent, initialQuery, onDone }: Props): React.JSX.Element {
  const { t } = useTranslation('chat');
  const { colors } = useConversationTheme();
  // Capture chat typography before the bottom-sheet portal leaves the thread's provider.
  const { fontSize } = useChatPresentation();
  const markdownStyle = useMemo(() => createChatMarkdownStyle(colors, fontSize), [colors, fontSize]);
  const selectionMenu = useMarkdownSelectionMenu();
  const [visible, setVisible] = useState(true);
  const [query, setQuery] = useState(initialQuery);
  const [selected, select] = useState<string>();
  const destination = useRef<OutlineDestination | undefined>(undefined);
  // A native sheet can finish dismissing after navigation. An identically
  // named row in a different conversation must never receive that jump.
  const mounted = useRef(false);
  React.useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const self = t('You');
  const entries = useMemo(() => chatOutline(rows, agent, self), [rows, agent, self]);
  const term = query.trim();
  const { results, more } = useMemo(() => findOutline(entries, term), [entries, term]);
  const count = results.length + (more ? '+' : '');
  const selection = selected ? results.find(result => result.key === selected) : undefined;
  const section = selection?.entry;
  const target = selection && outlineDestination(selection, '');
  const jump = (result: OutlineDestination) => {
    destination.current = result;
    Keyboard.dismiss();
    setVisible(false);
  };
  const back = () => select(undefined);
  const inThread = t('View in thread', { ns: 'common' });
  const title = term ? t('Search results') : t('Chat outline');
  return (
    <Sheet visible={visible} title={title} testID="thread-outline-sheet"
      titleContent={term && results.length > 0 ? (
        <View style={styles.heading} accessible accessibilityRole="header" accessibilityLiveRegion="polite"
          accessibilityLabel={[title, count].join(' ')}>
          <Text style={[styles.headingTitle, { color: colors.ink }]} numberOfLines={1}>{title}</Text>
          <Text style={[styles.count, { color: colors.inkSecondary }]} numberOfLines={1}>{count}</Text>
        </View>
      ) : undefined}
      snapPoints={SNAP_POINTS}
      onClose={() => setVisible(false)}
      onAfterClose={() => {
        if (mounted.current) onDone(destination.current);
      }}
      closeAccessibilityLabel={t('Close', { ns: 'common' })}
      headerRight={section ? <SheetHeaderButton icon={X} onPress={() => setVisible(false)}
        accessibilityLabel={t('Close', { ns: 'common' })} /> : undefined}
      headerLeading={section ? <SheetHeaderButton testID="thread-outline-back" icon={ChevronLeft} onPress={back}
        accessibilityLabel={t('Back', { ns: 'common' })} /> : undefined}
      footer={target ? (
        <View style={styles.footer}>
          <Button testID="thread-outline-locate" multiline variant="secondary" label={inThread}
            onPress={() => jump(target)} />
        </View>
      ) : undefined}>
      {section?.section && target ? (
        <BottomSheetScrollView style={styles.fill} key={selected} contentContainerStyle={styles.reading} testID="thread-outline-reading">
          <EnrichedMarkdownText testID="thread-outline-section" flavor={getChatMarkdownFlavor()}
            markdown={section.section} markdownStyle={markdownStyle} textBreakStrategy={CHAT_MARKDOWN_BREAK_STRATEGY}
            onLinkPress={openChatMarkdownLink} selectable selectionMenuConfig={selectionMenu} />
        </BottomSheetScrollView>
      ) : (
        <>
          <View style={styles.search}>
            <SearchInput inSheet testID="thread-outline-search" value={query} onChangeText={setQuery}
              style={styles.field} maxLength={MAX_CHAT_QUERY_LENGTH} placeholder={t('Search messages or sections')} />
          </View>
          <BottomSheetFlatList
            testID="thread-outline-list"
            data={results}
            keyExtractor={(item: OutlineResult) => item.key}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={styles.entries}
            ListEmptyComponent={<Text accessibilityLiveRegion="polite" style={[styles.empty, { color: colors.inkSecondary }]}>{t('No results', { ns: 'common' })}</Text>}
            renderItem={({ item, index }: { item: OutlineResult; index: number }) => {
              const { entry } = item;
              const Icon = term ? Search : entry.section ? Bookmark : MessageCircle;
              const excerpt = outlineExcerpt(item, term);
              const headline = excerpt?.chapterBody;
              const label = excerpt ? excerpt.before + excerpt.hit + excerpt.after : entry.title;
              return (
                <Pressable accessibilityRole="button" testID={'thread-outline-entry-' + item.key}
                  accessibilityLabel={[headline && entry.title, label, entry.author,
                    term && results.length > 1 && chatMatchPosition(index, results.length, more)].filter(Boolean).join(' · ')}
                  accessibilityHint={entry.section && !term ? undefined : inThread}
                  onPress={() => {
                    if (term || !entry.section) {
                      return jump(outlineDestination(item, term, { index, count: results.length, more }));
                    }
                    Keyboard.dismiss();
                    select(item.key);
                  }}
                  style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.surface }]}>
                  <Icon size={IconSize.sm} strokeWidth={1.75} color={colors.ink} />
                  <View style={styles.copy}>
                    {!excerpt || headline ? <Text numberOfLines={2} style={[styles.title, { color: colors.ink }]}>{entry.title}</Text> : null}
                    {excerpt ? (
                      <Text numberOfLines={3} style={[styles.excerpt, { color: colors.ink }]}>
                        {excerpt.before}<Text style={[styles.hit, { color: colors.canvas, backgroundColor: colors.ink }]}>{excerpt.hit}</Text>{excerpt.after}
                      </Text>
                    ) : null}
                    {entry.key === entry.messageKey && <Text numberOfLines={1} style={[styles.byline, { color: colors.inkSecondary }]}>{entry.author}</Text>}
                  </View>
                  <ChevronRight color={colors.inkSecondary} size={IconSize.sm} />
                </Pressable>
              );
            }}
          />
        </>
      )}
    </Sheet>
  );
}

// Only multiple matches need navigation. Keep the controls out of the timeline
// so they never cover the highlighted line or interrupt editing a draft.
export function ThreadFindBar({ search, onStep, onEdit, onClose }: {
  search: OutlineSearch;
  onStep: (direction: 1 | -1) => void;
  onEdit: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation('chat');
  const { colors } = useConversationTheme();
  const position = search.count ? chatMatchPosition(search.index, search.count, search.more) : t('No earlier match');
  const action = search.quote ? t('Back to quote') : t('Search messages or sections');
  return (
    <View style={[styles.navigation, { backgroundColor: colors.canvas }]} testID="thread-find-bar">
      {search.count ? (
        <Pressable style={styles.query} onPress={onEdit} accessibilityRole="button"
          testID={search.quote ? 'thread-find-return' : 'thread-find-edit'}
          accessibilityLabel={[action, search.term, position].join(' · ')}>
          {search.quote ? <>
            <CornerDownLeft size={IconSize.sm} color={colors.ink} />
            <View style={styles.fill}>
              <Text style={[styles.title, { color: colors.ink }]} numberOfLines={1}>{action}</Text>
              {search.count > 1 ? <Text style={[styles.count, { color: colors.inkSecondary }]} numberOfLines={1}>{position}</Text> : null}
            </View>
          </> : <>
            <Text style={[styles.title, styles.fill, { color: colors.ink }]} numberOfLines={1}>{search.term}</Text>
            <Text style={[styles.count, { color: colors.inkSecondary }]} numberOfLines={1}>{position}</Text>
          </>}
        </Pressable>
      ) : (
        <Text style={[styles.title, styles.fill, { color: colors.inkSecondary }]} numberOfLines={2}>{position}</Text>
      )}
      {search.count > 1 ? <>
        <FloatingButton testID="thread-find-earlier" icon={ChevronUp} appearance="plain"
          accessibilityLabel={t('Earlier match')} onPress={() => onStep(1)} />
        <FloatingButton testID="thread-find-later" icon={ChevronDown} appearance="plain"
          accessibilityLabel={t('Later match')} onPress={() => onStep(-1)} />
      </> : null}
      <FloatingButton testID="thread-find-close" icon={X} appearance="plain"
        accessibilityLabel={t('Close search')} onPress={onClose} />
    </View>
  );
}

const styles = StyleSheet.create({
  navigation: { flexDirection: 'row', alignItems: 'center', paddingStart: Space.lg, paddingEnd: Space.sm },
  query: { flex: 1, minHeight: ControlSize.floatingButton, flexDirection: 'row', alignItems: 'center', gap: Space.sm, marginEnd: Space.sm },
  fill: { flex: 1, minHeight: 0 },
  heading: { flexDirection: 'row', alignItems: 'center', gap: Space.sm },
  headingTitle: { flexShrink: 1, fontSize: FontSize.body, lineHeight: LineHeight.body, fontWeight: FontWeight.semibold },
  search: { flexDirection: 'row', alignItems: 'center', marginHorizontal: Space.lg, marginBottom: Space.sm },
  field: { flex: 1 },
  count: { fontSize: FontSize.caption, lineHeight: LineHeight.caption, fontVariant: ['tabular-nums'] },
  hit: { fontWeight: FontWeight.semibold },
  excerpt: { fontSize: FontSize.secondary, lineHeight: LineHeight.secondary },
  footer: { paddingHorizontal: Space.lg, paddingVertical: Space.md },
  entries: { paddingHorizontal: Space.sm, paddingBottom: Space.xl },
  row: {
    minHeight: ControlSize.settingsRow, paddingHorizontal: Space.lg, paddingVertical: Space.sm,
    flexDirection: 'row', alignItems: 'center', gap: Space.lg, borderRadius: Radius.card,
  },
  copy: { flex: 1, gap: Space.xs },
  title: { fontSize: FontSize.secondary, lineHeight: LineHeight.secondary, fontWeight: FontWeight.semibold },
  byline: { fontSize: FontSize.caption, lineHeight: LineHeight.caption },
  empty: { fontSize: FontSize.secondary, lineHeight: LineHeight.secondary, textAlign: 'center', padding: Space.xl },
  reading: { paddingHorizontal: Space.xl, paddingBottom: Space.xl, gap: Space.xl },
});
