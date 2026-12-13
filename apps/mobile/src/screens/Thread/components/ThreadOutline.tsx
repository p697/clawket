import React, { useMemo, useRef, useState } from 'react';
import { Keyboard, Pressable, StyleSheet, Text, View } from 'react-native';
import { BottomSheetFlatList, BottomSheetScrollView } from '@gorhom/bottom-sheet';
import { Bookmark, MessageCircle, X } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { EnrichedMarkdownText } from 'react-native-enriched-markdown';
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
import { SearchInput } from '../../../components/ui/SearchInput';
import { Sheet } from '../../../components/ui/Sheet';
import { SheetHeaderButton } from '../../../components/ui/SheetHeaderButton';
import { ControlSize, FontSize, FontWeight, IconSize, LineHeight, Radius, Space } from '../../../theme/tokens';
import type { ThreadTimelineItem } from '../model';
import { chatOutline, outlineExcerpt, type OutlineEntry } from '../outline';

const SNAP_POINTS = ['62%', '92%'];

type Props = Readonly<{
  rows: readonly ThreadTimelineItem[];
  agent: string;
  onDone: (messageKey?: string) => void;
}>;

// Mount for one specific route and presentation. A selected section opens in this sheet
// so native selection, reference links and the measured timeline stay intact underneath.
export function ThreadOutline({ rows, agent, onDone }: Props): React.JSX.Element {
  const { t } = useTranslation('chat');
  const { colors } = useConversationTheme();
  const { fontSize } = useChatPresentation();
  const [visible, setVisible] = useState(true);
  const [query, setQuery] = useState('');
  const [selected, select] = useState<string>();
  const destination = useRef<string | undefined>(undefined);
  // A native sheet can finish dismissing after navigation. An identically
  // named row in a different conversation must never receive that jump.
  const mounted = useRef(false);
  React.useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const self = t('You');
  const entries = useMemo(() => chatOutline(rows, agent, self), [rows, agent, self]);
  const section = selected ? entries.find(entry => entry.key === selected) : undefined;
  const term = query.trim().toLowerCase();
  const matches = useMemo(() => term
    ? entries.filter(entry => entry.search.includes(term)) : entries, [entries, term]);
  const selectionMenu = useMarkdownSelectionMenu();
  const markdownStyle = useMemo(() => createChatMarkdownStyle(colors, fontSize), [colors, fontSize]);
  const jump = (key: string) => {
    destination.current = key;
    Keyboard.dismiss();
    setVisible(false);
  };
  const back = () => select(undefined);
  const inThread = t('View in thread', { ns: 'common' });
  return (
    <Sheet visible={visible} title={t('Chat outline')} testID="thread-outline-sheet"
      snapPoints={SNAP_POINTS}
      onClose={() => setVisible(false)}
      onAfterClose={() => {
        if (mounted.current) onDone(destination.current);
      }}
      closeAccessibilityLabel={t('Close', { ns: 'common' })}
      headerRight={section ? <SheetHeaderButton icon={X} onPress={() => setVisible(false)}
        accessibilityLabel={t('Close', { ns: 'common' })} /> : undefined}
      headerLeading={section ? <SheetHeaderButton testID="thread-outline-back" icon={ChevronLeft} onPress={back}
        accessibilityLabel={t('Back', { ns: 'common' })} /> : undefined}>
      {section?.section ? (
        <BottomSheetScrollView key={section.key} contentContainerStyle={styles.reading} testID="thread-outline-reading">
          <EnrichedMarkdownText
            testID="thread-outline-section" flavor={getChatMarkdownFlavor()}
            markdown={section.section} markdownStyle={markdownStyle}
            textBreakStrategy={CHAT_MARKDOWN_BREAK_STRATEGY} onLinkPress={openChatMarkdownLink}
            selectable selectionMenuConfig={selectionMenu}
          />
          <Button testID="thread-outline-locate" multiline variant="secondary" label={inThread}
            onPress={() => jump(section.messageKey)} />
        </BottomSheetScrollView>
      ) : (
        <>
          <SearchInput inSheet testID="thread-outline-search" value={query} onChangeText={setQuery}
            style={styles.search} placeholder={t('Search', { ns: 'common' })} />
          <BottomSheetFlatList
            testID="thread-outline-list"
            data={matches}
            keyExtractor={(item: OutlineEntry) => item.key}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={styles.entries}
            ListEmptyComponent={<Text style={[styles.empty, { color: colors.inkSecondary }]}>{t('No results', { ns: 'common' })}</Text>}
            renderItem={({ item }: { item: OutlineEntry }) => {
              const Icon = item.section ? Bookmark : MessageCircle;
              const excerpt = outlineExcerpt(item, term);
              return (
                <Pressable accessibilityRole="button" testID={'thread-outline-entry-' + item.key}
                  accessibilityLabel={[item.title, excerpt, item.author].filter(Boolean).join(' · ')}
                  accessibilityHint={item.section ? undefined : inThread}
                  onPress={() => {
                    if (!item.section) return jump(item.messageKey);
                    Keyboard.dismiss();
                    select(item.key);
                  }}
                  style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.surface }]}>
                  <Icon size={IconSize.sm} strokeWidth={1.75} color={colors.ink} />
                  <View style={styles.copy}>
                    <Text numberOfLines={2} style={[styles.title, { color: colors.ink }]}>{item.title}</Text>
                    {excerpt && <Text numberOfLines={2} style={[styles.byline, { color: colors.inkSecondary }]}>{excerpt}</Text>}
                    {item.key === item.messageKey && <Text numberOfLines={1} style={[styles.byline, { color: colors.inkSecondary }]}>{item.author}</Text>}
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

const styles = StyleSheet.create({
  search: { marginHorizontal: Space.lg, marginBottom: Space.sm },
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
