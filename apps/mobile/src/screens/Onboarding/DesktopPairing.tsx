import React, { Fragment, useEffect, useRef, useState } from 'react';
import { AppState, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Circle, CircleAlert, CircleCheck, Clock } from 'lucide-react-native';
import { getGatewayBackendDescriptor } from '@clawket/agent-protocol';
import { Banner } from '../../components/ui/Banner';
import { Button } from '../../components/ui/Button';
import { LoadingState } from '../../components/ui/LoadingState';
import { PlatformMark } from '../../components/ui/PlatformMark';
import { SettingsDivider, SettingsGroup, SettingsRow } from '../../components/ui/SettingsGroup';
import { FlowHeader, PageIntro } from '../../components/ui/SetupPrimitives';
import { connectBackendPairingPayload, getConnectionRuntime, type ConnectionRuntimeSnapshot } from '../../connection';
import { pairDesktop, type PairOutcome } from '../../connection/pairing/desktop-pairing';
import { useAppTheme } from '../../theme';
import { FontSize, IconSize, LineHeight, Space } from '../../theme/tokens';
import { checkDigits } from '../../web-access/channel';
import { followDesktop } from '../../web-access/desktop-sync';
import { desktopChoices } from '../../web-access/desktop-ticket';
import { joinRoom, type Guest } from '../../web-access/guest';
import type { Choice } from '../../web-access/phone';

type Target = { connectionId: string; backendKind: Choice['backend'] };
type Progress = PairOutcome | 'connecting';
const outcomeMarks = { online: CircleCheck, saved: Clock, failed: CircleAlert, connecting: null };

function online(snapshot: ConnectionRuntimeSnapshot, { connectionId, backendKind }: Target) {
  if (snapshot.pausedConnectionIds?.includes(connectionId)
      || !snapshot.connections.some(connection => connection.id === connectionId && connection.backendKind === backendKind)) return false;
  if (snapshot.activeConnectionId !== connectionId) {
    return snapshot.watchedConnections?.some(row => row.connectionId === connectionId) ?? false;
  }
  return snapshot.activeState === 'ready' && !snapshot.switching
    && !snapshot.recovering && !snapshot.recoveryFailed && !snapshot.activePairingRequired
    && !(snapshot.error?.connectionId === connectionId && snapshot.error.operation === 'connect');
}

function readyForChat(snapshot: ConnectionRuntimeSnapshot, target: Target) {
  return snapshot.activeConnectionId === target.connectionId && online(snapshot, target);
}

type Props = {
  pairingKey: string;
  isPro: boolean;
  snapshot: ConnectionRuntimeSnapshot;
  onOpenChat?: (target: Target) => void;
  onPro(): void;
  onClose(): void;
  onDone(): void;
};

export function DesktopPairing({ pairingKey, isPro, snapshot, onOpenChat, onClose, onDone, onPro }: Props) {
  const { t } = useTranslation('config');
  const { theme: { colors } } = useAppTheme();
  const insets = useSafeAreaInsets();
  const pro = useRef(isPro);
  pro.current = isPro;
  const room = useRef<Guest | null>(null);
  const sending = useRef(false);
  const [saved, save] = useState<Record<number, Target>>({});
  const [offered, offer] = useState(false);
  const [follow, sync] = useState(true);
  const [choices, list] = useState<Choice[]>([]);
  const [selected, pick] = useState<number[]>([]);
  const [status, update] = useState<Record<number, Progress>>({});
  const [phase, set] = useState<'loading' | 'review' | 'working' | 'done' | 'error'>('loading');

  useEffect(() => {
    let active = true;
    function stop() {
      const guest = room.current;
      room.current = null;
      guest?.close();
      if (active && guest) set('error');
    }
    const sub = AppState.addEventListener('change', state => {
      if (state === 'background') stop();
    });
    try {
      room.current = joinRoom(pairingKey, 'enroll', {
        opened(guest) {
          void desktopChoices(guest, pairingKey, offer).then(rows => {
            if (room.current !== guest) return;
            list(rows);
            pick(pro.current ? rows.map((_, i) => i) : rows.length === 1 ? [0] : []);
            set('review');
          }, stop);
        },
        closed: stop,
      });
    } catch { set('error'); }
    return () => { active = false; sub.remove(); stop(); };
  }, [pairingKey]);

  const accepted = Object.keys(saved).length > 0;
  const finished = phase === 'done' || phase === 'error';
  const exit = () => {
    const guest = room.current;
    room.current = null;
    guest?.close();
    if (accepted) onDone();
    else onClose();
  };
  const submit = async () => {
    const guest = room.current;
    if (!guest || sending.current || phase !== 'review') return;
    const runtime = getConnectionRuntime();
    const allowed = () => pro.current || runtime.getSnapshot().connections.length === 0;
    if (!allowed() || (!pro.current && selected.length > 1)) return onPro();
    sending.current = true;
    set('working');
    let failed = false;
    const anchors: string[] = [];
    try {
      await pairDesktop({
        room: guest, choices, selected, allowed, pro: () => pro.current,
        current: () => room.current === guest,
        progress(index, result) {
          update(old => ({ ...old, [index]: result }));
        },
        async connect(payload, backendKind, index) {
          const result = await connectBackendPairingPayload({
            payload, backendKind, runtime, environment: 'production', debugMode: false,
          });
          const target = { connectionId: result.connectionId, backendKind };
          if (room.current !== guest) return 'saved';
          anchors.push(target.connectionId);
          save(old => ({ ...old, [index]: target }));
          return online(runtime.getSnapshot(), target) ? 'online' : 'saved';
        },
      });
      if (room.current === guest && offered && follow && pro.current && anchors.length === choices.length) {
        await followDesktop(guest, anchors, () => room.current === guest && pro.current);
      }
    } catch { failed = true; }
    if (room.current !== guest) return;
    room.current = null;
    guest.close();
    set(failed ? 'error' : 'done');
  };

  const labels = {
    connecting: t('Connecting…'), online: t('Online', { ns: 'common' }),
    saved: t('Saved', { ns: 'common' }), failed: t('Connection failed', { ns: 'common' }),
  };
  // A single selection may come online after the claim. Never choose for a group, even
  // if only one succeeded, or turn a tap on "View chats" into an unsolicited navigation.
  const single = phase === 'done' && selected.length === 1 ? saved[selected[0]] : undefined;
  const open = single && onOpenChat && readyForChat(snapshot, single) ? single : undefined;
  const finish = () => {
    if (open && onOpenChat && readyForChat(getConnectionRuntime().getSnapshot(), open)) onOpenChat(open);
    else exit();
  };
  const reviewing = phase === 'review';
  const rows = choices.flatMap(({ title, backend }, i) => {
    const checked = selected.includes(i);
    if (!reviewing && (!checked || !sending.current)) return [];
    const result = status[i];
    let outcome: Progress | undefined = result;
    if (saved[i]) outcome = online(snapshot, saved[i]) ? 'online' : 'saved';
    else if (finished && (!result || result === 'connecting')) outcome = 'failed';
    return [{ i, checked, backend, outcome, name: [getGatewayBackendDescriptor(backend).label, title].filter(Boolean).join(' · ') }];
  });
  const failed = rows.some(row => row.outcome === 'failed');
  const syncUnavailable = phase === 'error' && accepted && !failed;
  const finishLabel = open ? t('Open chat') : accepted ? t('View chats') : t('Use a new code');
  return <View style={[styles.screen, { paddingTop: insets.top, backgroundColor: colors.canvasGrouped }]}>
    <FlowHeader title={t('Connect a computer')} onBack={exit} />
    {phase === 'loading' ? <LoadingState message={t('Connecting', { ns: 'common' })} /> :
      <ScrollView contentContainerStyle={[styles.body, { paddingBottom: insets.bottom + Space.xl }]}>
        {phase === 'review' && <PageIntro title={checkDigits(pairingKey)}
          description={t('Continue only if the digits match your own screen.')} />}
        {rows.length > 0 && <SettingsGroup density="comfortable">
          {rows.map(({ i, checked, backend, outcome, name }, index) => {
            const Mark = reviewing ? (checked ? CircleCheck : Circle) : outcome && outcomeMarks[outcome];
            return <Fragment key={i}>
              {index ? <SettingsDivider inset="icon" /> : null}
              <SettingsRow testID={`desktop-agent-${i}`}
                title={name}
                leading={<PlatformMark platform={backend} size={IconSize.lg} />}
                subtitle={outcome ? labels[outcome] : undefined}
                accessibilityLabel={outcome ? [name, labels[outcome]].join(', ') : name}
                trailing={Mark ? <Mark color={checked ? colors.ink : colors.inkSecondary} size={IconSize.md} /> : undefined}
                selected={reviewing ? checked : undefined}
                onPress={reviewing ? () => pick(!isPro ? [i] : checked ? selected.filter(n => n !== i) : [...selected, i]) : undefined} />
            </Fragment>;
          })}
        </SettingsGroup>}
        {phase === 'review' && offered && isPro && selected.length === choices.length &&
          <SettingsGroup><SettingsRow title={t('Sync new agents from this computer')} selected={follow}
            trailing={follow ? <CircleCheck color={colors.ink} size={IconSize.md} /> : <Circle color={colors.inkSecondary} size={IconSize.md} />}
            onPress={() => sync(!follow)} /></SettingsGroup>}
        {phase === 'review' && !isPro && choices.length > 1 && <>
          <Text style={[styles.hint, { color: colors.inkSecondary }]}>{t('Choose one agent for free. Connect more with Pro.')}</Text>
          <Button label={t('View Pro')} variant="text" onPress={onPro} />
        </>}
        {syncUnavailable ? <Banner tone="warn" message={t('Connections saved. Could not set up sync for new agents.')} />
          : finished && (phase === 'error' || failed) &&
          <Banner tone="bad" message={accepted
            ? t('Generate a new code only for the agents that failed to connect.')
            : t('Check that Clawket is open on your computer and use a fresh code.')} />}
        {finished && rows.some(row => row.outcome === 'saved') &&
          <Text style={[styles.hint, { color: colors.inkSecondary }]}>{t('You can chat when saved agents come online.')}</Text>}
        {finished ? <Button testID="desktop-finish" variant="neutral" size="lg" multiline label={finishLabel} onPress={finish} /> :
          <Button testID="desktop-confirm" label={t('Connect')} variant="neutral" size="lg"
            disabled={!selected.length} loading={phase === 'working'} onPress={() => void submit()} />}
      </ScrollView>}
  </View>;
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  hint: { fontSize: FontSize.secondary, lineHeight: LineHeight.secondary },
  body: { paddingHorizontal: Space.lg, paddingTop: Space.lg, gap: Space.lg },
});
