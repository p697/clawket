import React, { useCallback, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Pause, Play, Trash2 } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { ConnectionDescriptor } from '@clawket/agent-protocol';
import { useConnectionOutages, useConnections } from '../../connection';
import { outageCopy } from '../../connection/outage-copy';
import type { ConnectionOutage } from '../../connection/reachability';
import { useAppTheme } from '../../theme';
import { FontSize, FontWeight, IconSize, LineHeight, Motion, Space } from '../../theme/tokens';
import { BACKEND_LABELS } from '../AccountSettings/model';
import { AccountSettingsPageHeader } from '../AccountSettings/AccountSettingsPageHeader';
import { ChevronRight } from '../../components/ui/DirectionalIcon';
import { PlatformMark } from '../../components/ui/PlatformMark';
import { Button } from '../../components/ui/Button';
import { ConfirmationModal } from '../../components/ui/ConfirmationModal';
import { OutageSheet } from '../../components/ui/OutageSheet';
import { SettingsDivider, SettingsGroup, SettingsRow } from '../../components/ui/SettingsGroup';
import {
  SwipeableRow,
  useSwipeableRowGroup,
  type SwipeableRowAction,
} from '../../components/ui/SwipeableRow';
import { connectionAgentDefaultName } from '../../connection/registry/connection-name';
import { groupByComputer, type AssistantLink, type ComputerGroup } from './computers';
import { noticeCenter, openNoticeSettings, useNoticeLine, useNoticeStatus, type NoticeStatus } from '../../client/notice-center';

type Props = {
  onBack: () => void;
  onAdd: () => void;
  onOpen: (id: string) => void;
  onPause?: (id: string) => Promise<unknown> | unknown;
  onResume?: (id: string) => Promise<unknown> | unknown;
  onReconnect?: (id: string) => Promise<unknown> | unknown;
  onRemove?: (id: string) => Promise<unknown> | unknown;
};

type ConnectionsData = Readonly<{
  connections: ReadonlyArray<ConnectionDescriptor>;
  pausedConnectionIds?: ReadonlyArray<string>;
  outages: ReadonlyMap<string, ConnectionOutage | null | undefined>;
  notices: Readonly<{ status: NoticeStatus; line?: string }>;
}>;

type PendingAction = Readonly<{ kind: 'pause' | 'remove'; connection: ConnectionDescriptor }>;
type Trouble = Readonly<{ connectionId: string; outage: ConnectionOutage; product: string }>;

/**
 * Computers and assistants: which computers this phone reaches, how each
 * assistant on them stands, and the one thing to do when something is wrong.
 */
export function ConnectionsScreen(props: Props): React.JSX.Element {
  const { connections, pausedConnectionIds } = useConnections();
  return <ConnectionsView {...props} connections={connections} pausedConnectionIds={pausedConnectionIds}
    outages={useConnectionOutages()} notices={{ status: useNoticeStatus(), line: useNoticeLine() }} />;
}

export function ConnectionsView({
  connections, pausedConnectionIds, outages, notices, onBack, onAdd, onOpen, onPause, onResume, onReconnect, onRemove,
}: Props & ConnectionsData): React.JSX.Element {
  const { t, i18n } = useTranslation(['config', 'common']);
  const { theme: { colors } } = useAppTheme();
  const insets = useSafeAreaInsets();
  const swipeGroup = useSwipeableRowGroup();
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [trouble, setTrouble] = useState<Trouble | null>(null);
  const [troubleOpen, setTroubleOpen] = useState(false);
  const locale = i18n?.resolvedLanguage;
  const computers = useMemo(() => groupByComputer(connections.map(connection => ({
    connection,
    paused: pausedConnectionIds?.includes(connection.id) ?? false,
    outage: outages.get(connection.id),
  }))), [connections, outages, pausedConnectionIds]);
  const describe = (outage: ConnectionOutage, product: string) => outageCopy(t, outage, { product, locale });

  // Swipe mirrors the connection page: pause / resume plus removal, each confirmed there and here alike.
  const swipeActions = useCallback((connection: ConnectionDescriptor, paused: boolean): ReadonlyArray<SwipeableRowAction> => [
    ...(paused
      ? onResume ? [{ key: 'resume', icon: Play, label: t('Resume', { ns: 'common' }),
        accessibilityLabel: t('Resume connection'), onPress: () => { void onResume(connection.id); } }] : []
      : onPause ? [{ key: 'pause', icon: Pause, label: t('Pause', { ns: 'common' }),
        accessibilityLabel: t('Pause connection'), onPress: () => setPending({ kind: 'pause', connection }) }] : []),
    ...(onRemove ? [{ key: 'remove', icon: Trash2, label: t('Remove', { ns: 'common' }), tone: 'destructive' as const,
      accessibilityLabel: t('Remove connection'), onPress: () => setPending({ kind: 'remove', connection }) }] : []),
  ], [onPause, onRemove, onResume, t]);

  const computerLine = ({ state }: ComputerGroup): string => {
    if (!state) return '';
    if (state.kind === 'online') return t('Online', { ns: 'common' });
    if (state.kind === 'paused') return t('Paused');
    // Nothing is known to be wrong: it connects when opened, or is on its way back.
    if (state.kind === 'idle') return '';
    return describe(state, '').line;
  };

  const assistantLine = ({ connection, paused, outage }: AssistantLink, computer: ComputerGroup): { text?: string; warn?: true } => {
    const product = BACKEND_LABELS[connection.backendKind];
    if (paused) return computer.state?.kind === 'paused' ? {} : { text: t('Paused') };
    if (outage?.kind === 'agent-stopped') return { text: t('Not running · Open it on the computer'), warn: true };
    // The computer's own line already says it for all of them; a row speaks up only when it differs.
    if (computer.state && (computer.state.kind !== 'online' || outage === null)) return {};
    if (outage === null) return { text: t('Connected') };
    if (outage === undefined) return {};
    // Another assistant proves this computer is on, so only this one's Clawket is missing.
    if (computer.state && (outage.kind === 'computer-offline' || outage.kind === 'unreachable')) {
      return { text: t('Not reachable · Restart Clawket on the computer'), warn: true };
    }
    return { text: describe(outage, product).line };
  };

  /** The first connection whose outage has steps to offer, when they are not on the row already. */
  const troubleOf = ({ links, state }: ComputerGroup): Trouble | null => {
    if (state?.kind === 'online') return null;
    const found = links.find(({ paused, outage }) => !paused && outage
      && (outage.kind === 'computer-offline' || outage.kind === 'unreachable' || outage.kind === 'no-network'));
    if (!found?.outage) return null;
    return { connectionId: found.connection.id, outage: state && 'lastSeenAt' in state ? state : found.outage,
      product: BACKEND_LABELS[found.connection.backendKind] };
  };

  const troubleCopy = trouble ? describe(trouble.outage, trouble.product) : null;
  return (
    <View style={[styles.screen, { backgroundColor: colors.canvasGrouped }]}>
      <AccountSettingsPageHeader testID="connections" title={t('Computers and assistants')} onBack={onBack} />
      <ScrollView contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + Space.xl }]}
        onScrollBeginDrag={swipeGroup.closeAll}>
        {computers.map((computer, computerIndex) => {
          const problem = troubleOf(computer);
          const showProblem = () => { setTrouble(problem); setTroubleOpen(true); };
          return <SettingsGroup density="comfortable" key={computer.name ?? 'other'} testID={`computer-${computerIndex}`}>
            {computer.name ? <Pressable testID={`computer-${computerIndex}-header`} disabled={!problem} onPress={showProblem}
              accessible accessibilityRole={problem ? 'button' : 'header'} accessibilityHint={problem ? t('What to do') : undefined}
              accessibilityLiveRegion="polite" style={({ pressed }) => [styles.computer, pressed && styles.pressed]}>
              <View style={styles.computerText}>
                <Text style={[styles.computerName, { color: colors.ink }]}>{computer.name}</Text>
                {computerLine(computer) ? <Text testID={`computer-${computerIndex}-state`} style={[styles.computerState,
                  { color: computer.state?.kind === 'online' ? colors.good : colors.inkSecondary }]}>{computerLine(computer)}</Text> : null}
              </View>
              {problem ? <ChevronRight size={IconSize.sm} color={colors.inkTertiary} strokeWidth={2} /> : null}
            </Pressable> : null}
            {computer.links.map((link, index) => {
              const { connection, paused } = link;
              const line = assistantLine(link, computer);
              return <React.Fragment key={connection.id}>
                {index > 0 ? <SettingsDivider /> : null}
                <SwipeableRow rowKey={connection.id} testID={`connection-swipe-${connection.id}`}
                  actions={swipeActions(connection, paused)} group={swipeGroup}>
                  <SettingsRow testID={`connection-list-${connection.id}`}
                    title={computer.name ? connectionAgentDefaultName(connection.backendKind) : connection.label}
                    leading={<PlatformMark platform={connection.backendKind} size={32} />}
                    subtitle={line.text} subtitleTone={line.warn ? 'warn' : undefined}
                    accessibilityLabel={[computer.name ? connectionAgentDefaultName(connection.backendKind) : connection.label,
                      line.text].filter(Boolean).join(', ')}
                    showChevron onPress={() => onOpen(connection.id)} />
                </SwipeableRow>
              </React.Fragment>;
            })}
            {problem && !computer.name ? <>
              <SettingsDivider inset="content" />
              <SettingsRow testID={`computer-${computerIndex}-help`} title={t('What to do')} showChevron
                onPress={showProblem} />
            </> : null}
          </SettingsGroup>;
        })}
        {connections.length === 0 ? <View style={styles.emptyState}>
          <Text style={[styles.empty, { color: colors.inkSecondary }]}>{t('No computer connected yet')}</Text>
          <Button testID="connections-add" size="lg" label={t('Connect a computer')} onPress={onAdd} />
        </View> : <>
          <PhoneNotices {...notices} />
          <SettingsGroup density="comfortable">
            <SettingsRow testID="connections-add" title={t('Connect another assistant')} showChevron onPress={onAdd} />
          </SettingsGroup>
        </>}
      </ScrollView>
      <OutageSheet testID="computer-help" visible={troubleOpen} title={troubleCopy?.status ?? ''}
        detail={troubleCopy?.detail}
        steps={troubleCopy?.steps ?? []} onClose={() => setTroubleOpen(false)}
        onRetry={() => { if (trouble) void onReconnect?.(trouble.connectionId); }} />
      <ConfirmationModal testID="connections-confirmation" visible={pending !== null} destructive={pending?.kind === 'remove'}
        title={pending?.kind === 'pause' ? t('Pause this connection?') : t('Remove connection')}
        message={pending?.kind === 'pause'
          ? t('All agents on this connection will go offline until you resume.')
          : t('Are you sure you want to delete "{{name}}"?', { name: pending?.connection.label ?? '' })}
        cancelLabel={t('Cancel', { ns: 'common' })}
        confirmLabel={pending?.kind === 'pause' ? t('Pause connection') : t('Remove', { ns: 'common' })}
        onClose={() => setPending(null)} onConfirm={() => {
          const action = pending;
          setPending(null);
          if (!action) return;
          void (action.kind === 'pause' ? onPause?.(action.connection.id) : onRemove?.(action.connection.id));
        }} />
    </View>
  );
}

/** What this phone does with notifications in one line, and the one thing to do about it. Both stay in one row, so nothing moves. */
function PhoneNotices({ status: { state, why, trial }, line }: ConnectionsData['notices']): React.JSX.Element | null {
  const { t } = useTranslation(['config', 'common']);
  // A build without notifications has nothing to offer. A phone without the service deserves the reason.
  if (state === 'checking' || (state === 'unavailable' && (why ?? 'build') === 'build')) return null;
  const isTrying = trial === 'sending' || trial === 'sent';
  const [action, onPress] = {
    unavailable: [undefined, undefined],
    off: [t('Turn on'), () => { void noticeCenter.change(true).catch(() => undefined); }],
    denied: [t('Open Settings', { ns: 'common' }), openNoticeSettings],
    on: [t('Send a test'), isTrying ? undefined : () => noticeCenter.try()],
  }[state] as [string | undefined, (() => void) | undefined];
  return (
    <SettingsGroup density="comfortable" testID="phone-notices">
      <SettingsRow testID="phone-notices-row" title={t('Notifications on this phone')} subtitle={line} value={action} onPress={onPress} />
    </SettingsGroup>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { paddingHorizontal: Space.lg, paddingTop: Space.lg, gap: Space.md },
  computer: { flexDirection: 'row', alignItems: 'center', gap: Space.md, paddingHorizontal: Space.lg, paddingTop: Space.lg, paddingBottom: Space.sm },
  computerText: { flex: 1, gap: Space.xs / 2 },
  pressed: { opacity: Motion.pressedOpacity },
  computerName: { fontSize: FontSize.body, lineHeight: LineHeight.body, fontWeight: FontWeight.semibold },
  computerState: { fontSize: FontSize.secondary, lineHeight: LineHeight.secondary, fontVariant: ['tabular-nums'] },
  emptyState: { paddingVertical: Space.xxl, alignItems: 'stretch', gap: Space.lg },
  empty: { fontSize: FontSize.secondary, lineHeight: LineHeight.secondary, textAlign: 'center' },
});
