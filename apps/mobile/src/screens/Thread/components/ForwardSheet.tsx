import React, { useMemo, useRef, useState } from 'react';
import { Keyboard, StyleSheet, Text, View } from 'react-native';
import { BottomSheetFlatList } from '@gorhom/bottom-sheet';
import { useTranslation } from 'react-i18next';
import { quoteProjectLabel, quoteWithProject } from '../../../chat/messageQuote';
import { AgentAvatar } from '../../../components/ui/AgentAvatar';
import { CompositionSafeBottomSheetTextInput } from '../../../components/ui/CompositionSafeBottomSheetTextInput';
import { SearchInput } from '../../../components/ui/SearchInput';
import { SettingsRow } from '../../../components/ui/SettingsGroup';
import { numberedAgent } from '../../../chat/rosterLabels';
import { Sheet } from '../../../components/ui/Sheet';
import { ThemedSwitch } from '../../../components/ui/ThemedSwitch';
import { useAppTheme } from '../../../theme';
import { ControlSize, FontSize, LineHeight, Radius, Space } from '../../../theme/tokens';
import { matchForwardTargets, type ForwardTarget } from '../forwardTargets';

const SNAP_POINTS = ['78%', '92%'];

export type ForwardChoice = Readonly<{ target: ForwardTarget; text: string; includeProject?: boolean }>;

/** Select while visible, revalidate and navigate only after the sheet has closed. */
export function ForwardSheet({ targets, initialText, attribution, project, onDone }: Readonly<{
  targets: readonly ForwardTarget[];
  initialText: string;
  attribution: string;
  project?: string;
  onDone: (choice?: ForwardChoice) => void;
}>) {
  const { theme: { colors } } = useAppTheme();
  const { t } = useTranslation('chat');
  const [visible, setVisible] = useState(true);
  const [query, search] = useState('');
  const [text, edit] = useState(initialText);
  const [includeProject, setIncludeProject] = useState(false);
  const projectLabel = project && quoteProjectLabel(t, project);
  const results = useMemo(() => matchForwardTargets(targets, query), [query, targets]);
  const closing = useRef(false);
  const pending = useRef<ForwardChoice | undefined>(undefined);
  const finished = useRef(false);
  React.useLayoutEffect(() => {
    finished.current = false;
    return () => { finished.current = true; };
  }, []);
  function close(target?: ForwardTarget) {
    if (closing.current || finished.current || (target && !text.trim())) return;
    closing.current = true;
    if (target) pending.current = { target, text, ...(project && includeProject ? { includeProject } : {}) };
    Keyboard.dismiss();
    setVisible(false);
  }

  return (
    <Sheet title={t('Choose a chat')} testID="forward-sheet" visible={visible}
      closeAccessibilityLabel={t('Close', { ns: 'common' })} snapPoints={SNAP_POINTS}
      onClose={() => close()} onAfterClose={() => {
        if (finished.current) return;
        finished.current = true;
        onDone(pending.current);
      }}>
      {targets.length > 5 || query ? (
        <SearchInput inSheet appearance="quiet" testID="forward-search" value={query} onChangeText={search}
          style={styles.search} placeholder={t('Search sessions')} />
      ) : null}
      <BottomSheetFlatList
        data={results}
        keyExtractor={(item: ForwardTarget) => item.identity}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.body}
        ListHeaderComponent={
          <View style={styles.header}>
            <Text style={[styles.help, { color: colors.inkSecondary }]}>{t('Only the text below will be added to the existing draft. You decide when to send it.')}</Text>
            <View style={[styles.preview, { backgroundColor: colors.surface }]}>
              <Text style={[styles.caption, { color: colors.inkSecondary }]}>
                {quoteWithProject(attribution, includeProject, project)}
              </Text>
              <CompositionSafeBottomSheetTextInput multiline testID="forward-text" accessibilityLabel={t('Edit quote')}
                value={text} onChangeText={edit} textAlignVertical="top" style={[styles.input, { color: colors.ink }]} />
            </View>
            {projectLabel ? (
              <View style={styles.project}>
                <Text style={[styles.help, styles.projectLabel, { color: colors.ink }]}>{projectLabel}</Text>
                <ThemedSwitch testID="forward-project" accessibilityLabel={projectLabel}
                  value={includeProject} onValueChange={setIncludeProject} />
              </View>
            ) : null}
          </View>
        }
        ListEmptyComponent={<Text style={[styles.empty, { color: colors.inkSecondary }]}>{query.trim()
          ? t('No results', { ns: 'common' }) : t('No other chats can receive messages right now.')}</Text>}
        renderItem={({ item, index }: { item: ForwardTarget; index: number }) => (
          <SettingsRow title={item.name} titleSuffix={item.titleNumber ? '#' + item.titleNumber : undefined}
            style={styles.row}
            subtitle={[item.description, item.preview].filter(Boolean).join('\n') || undefined}
            subtitleLines={item.preview ? 3 : 2} showChevron
            accessibilityLabel={[numberedAgent(item.name, item.titleNumber), item.description, item.preview].filter(Boolean).join(', ')}
            testID={`forward-target-${index}`} disabled={!text.trim() || !visible}
            leading={<AgentAvatar agentId={item.agentId} name={item.avatarName || item.name} emoji={item.emoji}
              variant="sheet" platform={item.backendKind} avatarUrl={item.avatarUrl} />}
            onPress={() => close(item)} />
        )}
      />
    </Sheet>
  );
}

const styles = StyleSheet.create({
  search: { marginHorizontal: Space.lg, marginBottom: Space.sm },
  body: { paddingBottom: Space.xl },
  row: { paddingHorizontal: Space.lg },
  header: { gap: Space.md, paddingHorizontal: Space.lg, paddingBottom: Space.md },
  help: { fontSize: FontSize.secondary, lineHeight: LineHeight.secondary },
  project: { minHeight: ControlSize.floatingButton, flexDirection: 'row', alignItems: 'center', gap: Space.md },
  projectLabel: { flex: 1 },
  preview: { paddingHorizontal: Space.md, paddingVertical: Space.sm, borderRadius: Radius.card },
  caption: { fontSize: FontSize.caption, lineHeight: LineHeight.caption },
  input: { fontSize: FontSize.body, minHeight: ControlSize.floatingButton, maxHeight: LineHeight.body * 4,
    paddingHorizontal: 0, paddingVertical: Space.sm },
  empty: { fontSize: FontSize.secondary, lineHeight: LineHeight.secondary, padding: Space.xl, textAlign: 'center' },
});
