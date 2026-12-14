import React, { Fragment, useEffect, useRef, useState } from 'react';
import { AppState, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Circle, CircleCheck } from 'lucide-react-native';
import { getGatewayBackendDescriptor } from '@clawket/agent-protocol';
import { Banner } from '../../components/ui/Banner';
import { Button } from '../../components/ui/Button';
import { LoadingState } from '../../components/ui/LoadingState';
import { PlatformMark } from '../../components/ui/PlatformMark';
import { SettingsDivider, SettingsGroup, SettingsRow } from '../../components/ui/SettingsGroup';
import { FlowHeader, PageIntro } from '../../components/ui/SetupPrimitives';
import { connectBackendPairingPayload, getConnectionRuntime } from '../../connection';
import { pairDesktop, type PairOutcome } from '../../connection/pairing/desktop-pairing';
import { useAppTheme } from '../../theme';
import { FontSize, IconSize, LineHeight, Space } from '../../theme/tokens';
import { checkDigits } from '../../web-access/channel';
import { followDesktop } from '../../web-access/desktop-sync';
import { desktopChoices } from '../../web-access/desktop-ticket';
import { joinRoom, type Guest } from '../../web-access/guest';
import type { Choice } from '../../web-access/phone';

type Props = {
  pairingKey: string;
  isPro: boolean;
  onPro(): void;
  onClose(): void;
  onDone(): void;
};

export function DesktopPairing({ pairingKey, isPro, onClose, onDone, onPro }: Props) {
  const { t } = useTranslation('config');
  const { theme: { colors } } = useAppTheme();
  const insets = useSafeAreaInsets();
  const pro = useRef(isPro);
  pro.current = isPro;
  const room = useRef<Guest | null>(null);
  const sending = useRef(false);
  const accepted = useRef(false);
  const [offered, offer] = useState(false);
  const [follow, sync] = useState(true);
  const [choices, list] = useState<Choice[]>([]);
  const [selected, pick] = useState<number[]>([]);
  const [status, update] = useState<Record<number, PairOutcome | 'connecting'>>({});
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

  const finished = phase === 'done' || phase === 'error';
  const exit = () => {
    const guest = room.current;
    room.current = null;
    guest?.close();
    if (accepted.current) onDone();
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
        async connect(payload, backendKind) {
          const result = await connectBackendPairingPayload({
            payload, backendKind, runtime, environment: 'production', debugMode: false,
          });
          anchors.push(result.connectionId);
          accepted.current = true;
          const snapshot = runtime.getSnapshot();
          return snapshot.activeConnectionId === result.connectionId && snapshot.activeState === 'ready'
            ? 'online' : 'saved';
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
  return <View style={[styles.screen, { paddingTop: insets.top, backgroundColor: colors.canvasGrouped }]}>
    <FlowHeader title={t('Connect a computer')} onBack={exit} />
    {phase === 'loading' ? <LoadingState message={t('Connecting', { ns: 'common' })} /> :
      <ScrollView contentContainerStyle={[styles.body, { paddingBottom: insets.bottom + Space.xl }]}>
        {phase === 'review' && <PageIntro title={checkDigits(pairingKey)}
          description={t('Continue only if the digits match your own screen.')} />}
        {choices.length > 0 && <SettingsGroup density="comfortable">
          {choices.map(({ title, backend }, i) => {
            const checked = selected.includes(i);
            const Mark = checked ? CircleCheck : Circle;
            const result = status[i];
            const outcome = finished && checked && (!result || result === 'connecting') ? 'failed' : result;
            return <Fragment key={i}>
              {i ? <SettingsDivider inset="icon" /> : null}
              <SettingsRow testID={`desktop-agent-${i}`}
                title={[getGatewayBackendDescriptor(backend).label, title].filter(Boolean).join(' · ')}
                leading={<PlatformMark platform={backend} size={IconSize.lg} />}
                subtitle={outcome ? labels[outcome] : undefined}
                trailing={<Mark color={checked ? colors.ink : colors.inkSecondary} size={IconSize.md} />}
                selected={checked} disabled={phase !== 'review'}
                onPress={() => pick(!isPro ? [i] : checked ? selected.filter(n => n !== i) : [...selected, i])} />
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
        {(phase === 'error' || Object.values(status).includes('failed')) &&
          <Banner tone="bad" message={t('Check that Clawket is open on your computer and use a fresh code.')} />}
        {finished ? <Button label={t('Done', { ns: 'common' })} onPress={exit} /> :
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
