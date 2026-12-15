import React, { Fragment, useEffect, useRef, useState } from 'react';
import { AppState, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import Animated, { FadeIn, useReducedMotion } from 'react-native-reanimated';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Circle, CircleAlert, CircleCheck, Clock } from 'lucide-react-native';
import { AgentAvatar } from '../../components/ui/AgentAvatar';
import { Banner } from '../../components/ui/Banner';
import { Button } from '../../components/ui/Button';
import { LoadingState } from '../../components/ui/LoadingState';
import { PlatformDisc, PlatformMark } from '../../components/ui/PlatformMark';
import { SettingsDivider, SettingsGroup, SettingsRow } from '../../components/ui/SettingsGroup';
import { FlowHeader, PageIntro } from '../../components/ui/SetupPrimitives';
import { ThemedSwitch } from '../../components/ui/ThemedSwitch';
import { connectBackendPairingPayload, getConnectionRuntime, type ConnectionRuntimeSnapshot } from '../../connection';
import { pairDesktop, type PairOutcome } from '../../connection/pairing/desktop-pairing';
import { resolveConnectedThreadTarget, type ConnectedThreadTarget } from '../../connection/session-scope';
import { useAppTheme } from '../../theme';
import { ControlSize, FontSize, FontWeight, IconSize, LineHeight, Motion, Space } from '../../theme/tokens';
import { checkDigits } from '../../web-access/channel';
import { followDesktop } from '../../web-access/desktop-sync';
import { desktopReviewNames } from '../../web-access/desktop-review';
import { desktopChoices } from '../../web-access/desktop-ticket';
import { joinRoom, type Guest } from '../../web-access/guest';
import type { Choice } from '../../web-access/phone';

type Target = { connectionId: string; backendKind: Choice['backend'] };
type Progress = PairOutcome | 'connecting';
const outcomeMarks = { online: CircleCheck, saved: Clock, failed: CircleAlert, connecting: null };
const reveal = FadeIn.duration(Motion.duration.fast);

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

// The same destination as the onboarding route, if discovery has already finished.
// Never wait for the catalog, load a remote portrait, or name someone from a previous pairing.
function liveRecipient(snapshot: ConnectionRuntimeSnapshot, { connectionId, backendKind }: Target) {
  const group = snapshot.roster.find(row => row.connection.id === connectionId);
  if (group?.source !== 'live' || group.connection.backendKind !== backendKind) return;
  const agents = group.agents.map(row => row.agent);
  const target = resolveConnectedThreadTarget(backendKind, agents);
  const matches = agents.filter(agent => agent.agentId === target.agentId);
  const agent = matches[0];
  if (matches.length !== 1 || agent.connectionId !== connectionId || !agent.name.trim()) return;
  return { ...target, name: agent.name.trim(), emoji: agent.emoji };
}

type Props = {
  pairingKey: string;
  isPro: boolean;
  snapshot: ConnectionRuntimeSnapshot;
  onOpenChat?: (target: Target & { reviewedChat?: ConnectedThreadTarget }) => void;
  onPro(): void;
  onClose(): void;
  onDone(): void;
};

export function DesktopPairing({ pairingKey, isPro, snapshot, onOpenChat, onClose, onDone, onPro }: Props) {
  const { t } = useTranslation('config');
  const { theme: { colors } } = useAppTheme();
  const insets = useSafeAreaInsets();
  const { height, fontScale } = useWindowDimensions();
  const reduceMotion = useReducedMotion();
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
    if (!guest || !selected.length || sending.current || phase !== 'review') return;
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
  const recipient = open && liveRecipient(snapshot, open);
  const finish = () => {
    if (!open || !onOpenChat) return exit();
    const latest = getConnectionRuntime().getSnapshot();
    if (!readyForChat(latest, open)) return exit();
    if (recipient) {
      const next = liveRecipient(latest, open);
      if (next?.agentId !== recipient.agentId || next.sessionKey !== recipient.sessionKey) return exit();
      return onOpenChat({ ...open, reviewedChat: { agentId: next.agentId, sessionKey: next.sessionKey } });
    }
    onOpenChat(open);
  };
  const reviewing = phase === 'review';
  const names = desktopReviewNames(choices);
  const rows = choices.flatMap(({ backend }, i) => {
    const checked = selected.includes(i);
    if (!reviewing && (!checked || !sending.current)) return [];
    const result = status[i];
    let outcome: Progress | undefined = result;
    if (saved[i]) outcome = online(snapshot, saved[i]) ? 'online' : 'saved';
    else if (finished && (!result || result === 'connecting')) outcome = 'failed';
    return [{ i, checked, backend, outcome, name: names[i].name }];
  });
  const failed = rows.some(row => row.outcome === 'failed');
  const syncUnavailable = phase === 'error' && accepted && !failed;
  const disconnected = finished && !accepted && rows.length === 0;
  const newCode = t('On your computer, go to Devices & Connections → Connect phone and generate a code.');
  const finishLabel = open ? t('Open chat') : accepted ? t('View chats') : t('Use a new code');
  const ready = open && rows[0];
  const showProduct = ready && recipient && recipient.name !== ready.name;
  const freeChoice = reviewing && !isPro && choices.length > 1;
  const showSync = reviewing && offered && isPro && selected.length === choices.length;
  const syncLabel = t('Sync new agents from this computer');
  const chosen = selected.length === 1 ? names[selected[0]] : undefined;
  // An off-screen choice needs its project when even the numbered label
  // could refer to more than one row. Keep long names out of the button.
  const project = reviewing && chosen && names.some(other => other !== chosen && other.short === chosen.short)
    ? choices[selected[0]].title.trim() : '';
  const label = chosen
    ? t('Connect {{backend}}', { backend: chosen.short })
    : isPro && choices.length > 1 ? t('Connect selected ({{amount}})', { amount: selected.length }) : t('Connect');
  const current = rows.find(row => row.outcome === 'connecting');
  // The decision about future Agents always travels with the action. In a
  // short pane or with large accessibility text both can scroll into view.
  const available = height - insets.top - insets.bottom;
  const dock = available >= 480 && fontScale <= 1.5;
  // Use the standard row height for a long list on a short phone, but
  // keep comfortable's unlimited title lines for long project names.
  const compactChoice = available < 720 && choices.length > 4 ? styles.compactChoice : undefined;
  const actions = phase !== 'loading' && <View testID="desktop-actions" style={[styles.actions,
    dock && { paddingHorizontal: Space.lg, paddingBottom: Math.max(Space.lg, insets.bottom) }]}>
    {showSync && <SettingsGroup density="comfortable">
      <SettingsRow style={compactChoice} title={syncLabel}
        trailing={<ThemedSwitch testID="desktop-sync" accessibilityLabel={syncLabel}
          value={follow} onValueChange={sync} />} />
    </SettingsGroup>}
    {project ? <Text numberOfLines={1} ellipsizeMode="middle" style={[styles.progress, { color: colors.inkSecondary }]}>
      {project}
    </Text> : null}
    {phase === 'working' && <Text testID="desktop-progress" accessibilityLiveRegion="polite" numberOfLines={2}
      style={[styles.progress, { color: colors.inkSecondary }]}>
      {current ? [labels.connecting, `${selected.indexOf(current.i) + 1} / ${selected.length}`, current.name].join(' ') : labels.connecting}
    </Text>}
    {finished ? <Button testID="desktop-finish" variant="neutral" size="lg" multiline label={finishLabel} onPress={finish} /> :
      <Button testID="desktop-confirm" label={label} variant="neutral" size="lg" multiline
        accessibilityLabel={project && chosen ? t('Connect {{backend}}', { backend: chosen.name }) : label}
        disabled={!selected.length} loading={phase === 'working'} onPress={() => void submit()} />}
  </View>;
  return <View style={[styles.screen, { paddingTop: insets.top, paddingLeft: insets.left, paddingRight: insets.right,
    backgroundColor: colors.canvasGrouped }]}>
    <FlowHeader title={t('Connect a computer')} onBack={exit} />
    {phase === 'loading' ? <LoadingState message={t('Connecting', { ns: 'common' })} /> :
      <ScrollView key={phase} testID="desktop-review-scroll"
        contentContainerStyle={[styles.body, (ready || disconnected) && styles.center, { paddingBottom: dock ? Space.lg : insets.bottom + Space.xl }]}>
        {reviewing && <PageIntro title={checkDigits(pairingKey)}
          description={[t('Connect only if the digits match those on your own computer.'),
            freeChoice && t('Choose one agent for free. Connect more with Pro.')].filter(Boolean).join('\n')} />}
        {disconnected && <View style={styles.ready} accessibilityLiveRegion="polite">
          <CircleAlert size={IconSize.lg} color={colors.inkSecondary} />
          <Text style={[styles.name, { color: colors.ink }]}>{labels.failed}</Text>
          <Text style={[styles.progress, { color: colors.inkSecondary }]}>{newCode}</Text>
        </View>}
        {syncUnavailable && <Banner tone="warn" message={t('Connections saved. Could not set up sync for new agents.')} />}
        {finished && failed && <Banner tone="bad" message={accepted
          ? t('On your computer, generate a new code only for the agents that failed to connect.')
          : newCode} />}
        {finished && rows.some(row => row.outcome === 'saved') &&
          <Text style={[styles.hint, { color: colors.inkSecondary }]}>{t('You can chat when saved agents come online.')}</Text>}
        {ready ? <Animated.View testID={`desktop-agent-${ready.i}`} style={styles.ready} entering={reduceMotion ? undefined : reveal}
          accessible accessibilityLabel={[recipient?.name ?? ready.name, showProduct && ready.name, labels.online].filter(Boolean).join(', ')}>
          {recipient ? <AgentAvatar agentId={recipient.agentId} name={recipient.name} emoji={recipient.emoji}
            platform={ready.backend} platformBadge /> :
            <PlatformDisc platform={ready.backend} size={ControlSize.settingsRowComfortable} glyph={0.54} />}
          <View style={styles.identity}>
            <Text style={[styles.name, { color: colors.ink }]}>{recipient?.name ?? ready.name}</Text>
            {showProduct && <Text style={[styles.progress, { color: colors.inkSecondary }]}>{ready.name}</Text>}
          </View>
          <View style={styles.online}>
            <CircleCheck size={IconSize.sm} color={colors.inkSecondary} />
            <Text style={[styles.hint, { color: colors.inkSecondary }]}>{labels.online}</Text>
          </View>
        </Animated.View> : rows.length > 0 && <SettingsGroup density="comfortable">
          {rows.map(({ i, checked, backend, outcome, name }, index) => {
            const Mark = reviewing ? (checked ? CircleCheck : Circle) : outcome && outcomeMarks[outcome];
            return <Fragment key={i}>
              {index ? <SettingsDivider inset="icon" /> : null}
              <SettingsRow testID={`desktop-agent-${i}`} style={compactChoice}
                title={name}
                leading={<PlatformMark platform={backend} size={IconSize.lg} />}
                subtitle={outcome ? labels[outcome] : undefined}
                accessibilityLabel={outcome ? [name, labels[outcome]].join(', ') : name}
                trailing={Mark ? <Animated.View key={outcome ?? String(checked)} entering={reduceMotion ? undefined : reveal}>
                  <Mark color={checked ? colors.ink : colors.inkSecondary} size={IconSize.md} />
                </Animated.View> : undefined}
                selected={reviewing ? checked : undefined}
                onPress={reviewing ? () => pick(!isPro ? [i] : checked ? selected.filter(n => n !== i) : [...selected, i]) : undefined} />
            </Fragment>;
          })}
        </SettingsGroup>}
        {freeChoice && <Button label={t('View Pro')} variant="text" onPress={onPro} />}
        {!dock && actions}
      </ScrollView>}
    {dock && actions}
  </View>;
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  hint: { fontSize: FontSize.secondary, lineHeight: LineHeight.secondary },
  progress: { fontSize: FontSize.secondary, lineHeight: LineHeight.secondary, textAlign: 'center' },
  actions: { gap: Space.md, paddingTop: Space.sm },
  compactChoice: { minHeight: ControlSize.settingsRow, paddingVertical: Space.sm },
  center: { flexGrow: 1, justifyContent: 'center' },
  ready: { alignItems: 'center', gap: Space.md },
  identity: { alignItems: 'center', gap: Space.xs },
  name: { fontSize: FontSize.title, lineHeight: LineHeight.title, fontWeight: FontWeight.semibold, textAlign: 'center' },
  online: { flexDirection: 'row', alignItems: 'center', gap: Space.xs },
  body: { paddingHorizontal: Space.lg, paddingTop: Space.lg, gap: Space.lg },
});
