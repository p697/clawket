import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { BottomSheetScrollView } from '@gorhom/bottom-sheet';
import { Folder, Folders, Check } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import type { ProjectDescriptor } from '@clawket/agent-protocol';
import type { RecipientLabel } from '../../chat/recipientLabels';
import { Sheet } from '../../components/ui/Sheet';
import { SearchInput } from '../../components/ui/SearchInput';
import { SettingsGroup, SettingsRow } from '../../components/ui/SettingsGroup';
import { useAppTheme } from '../../theme';
import { Space, IconSize, FontSize, LineHeight } from '../../theme/tokens';

/** A selected row shows its check; the others show how many conversations the choice would list. */
function countValue(count: number | undefined, selected: boolean): string | undefined {
  return !selected && count ? String(count) : undefined;
}

const emptySearch = () => ({ query: '', session: {} });

export function ProjectPicker({ visible, projects, labels, counts, totalCount, selected, creating, status, context, disabled, onClose, onSelect }: {
  visible: boolean; projects: readonly ProjectDescriptor[]; selected: string | null; creating: boolean;
  labels: ReadonlyMap<string, RecipientLabel>;
  /** Conversations per project id in the list the picker filters. */
  status?: React.ReactNode; context?: string; disabled?: boolean;
  counts?: Readonly<Record<string, number>>; totalCount?: number;
  onClose(): void; onSelect(id: string | null): void;
}): React.JSX.Element {
  const { t } = useTranslation('common'); const { theme } = useAppTheme();
  const [{ query, session }, setSearch] = useState(emptySearch);
  useEffect(() => { if (!visible) setSearch(emptySearch()); }, [visible]);
  // A delayed composing edit belongs to the search that received it, even after a clear.
  const changeQuery = (text: string) => setSearch(current =>
    current.session === session ? { session, query: text } : current);
  // A folder that no longer exists cannot host a new chat. It stays out of the
  // way there until searched for; the filter picker still lists it for its history.
  const needle = query.trim().toLowerCase();
  const filtered = projects.filter(p => (!creating || p.available || needle)
    && `${labels.get(p.id)?.text ?? p.name} ${p.path}`.toLowerCase().includes(needle));
  const check = <Check size={IconSize.md} color={theme.colors.ink} />;
  // A fixed viewport keeps the scrollable rows clear of Android's navigation buttons.
  return <Sheet visible={visible} stackBehavior="push" title={t(creating ? 'Choose a project' : 'Projects')} onClose={onClose} closeAccessibilityLabel={t('Close')} snapPoints={['70%']} testID="codex-project-picker">
    {context ? <Text style={[styles.context, { color: theme.colors.inkSecondary }]} numberOfLines={1}>{context}</Text> : null}
    <View style={styles.search}>
      <SearchInput inSheet appearance="quiet" nativeEditSession={session} value={query}
        onChangeText={changeQuery} onClear={() => setSearch(emptySearch())} placeholder={t('Search projects')} />
    </View>
    <BottomSheetScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
      {status}
      <SettingsGroup chrome="plain">
        {!creating && !query ? <SettingsRow testID="codex-project-all" title={t('All projects')} leading={<Folders size={IconSize.md} color={theme.colors.inkSecondary} />} value={countValue(totalCount, !selected)} trailing={!selected ? check : undefined} onPress={() => onSelect(null)} /> : null}
        {filtered.map(p => {
          const label = labels.get(p.id);
          const active = selected === p.id;
          const count = countValue(counts?.[p.id], active);
          return <SettingsRow key={p.id} title={p.name} titleSuffix={label?.ordinal ? '#' + label.ordinal : undefined}
            subtitle={p.path} selected={active} disabled={disabled || (creating && !p.available)}
            accessibilityLabel={[label?.text ?? p.name, p.path, count].filter(Boolean).join(', ')}
            leading={<Folder size={IconSize.md} color={theme.colors.inkSecondary} />}
            value={count} trailing={active ? check : undefined}
            onPress={() => onSelect(p.id)} testID={`codex-project-${p.id}`} />;
        })}
      </SettingsGroup>
      {filtered.length === 0 && query.trim() ? <Text style={[styles.empty, { color: theme.colors.inkSecondary }]}>{t('No results')}</Text> : null}
    </BottomSheetScrollView>
  </Sheet>;
}
const styles = StyleSheet.create({ context: { textAlign: 'center', fontSize: FontSize.secondary, lineHeight: LineHeight.secondary, paddingHorizontal: Space.lg, paddingBottom: Space.md }, search: { paddingHorizontal: Space.lg, paddingBottom: Space.md }, body: { paddingHorizontal: Space.lg, paddingBottom: Space.xl }, empty: { fontSize: FontSize.secondary, lineHeight: LineHeight.secondary, textAlign: 'center', paddingVertical: Space.xl } });
