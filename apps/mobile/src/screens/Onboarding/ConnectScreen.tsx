import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Platform, StyleSheet, Text, View } from 'react-native';
import Animated, { FadeIn, FadeOut, useReducedMotion } from 'react-native-reanimated';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/Button';
import { Companion } from '../../components/ui/Companion';
import { CompanionScene } from '../../components/ui/companion/CompanionScene';
import { PageIntro } from '../../components/ui/SetupPrimitives';
import { SegmentedTabs } from '../../components/ui/SegmentedTabs';
import { useAppTheme } from '../../theme';
import { FontSize, FontWeight, LineHeight, Motion, Radius, Space } from '../../theme/tokens';
import { AgentInstallSheet, type AgentInstallSheetProps } from './AgentInstallSheet';
import type { InstallableBackendKind } from './install-guide';
import {
  agentName, buildPairingCommand, buildPairingMessage, isAssistant,
  type LocalModelEngine, type OnboardingStatus, type PairableBackendKind,
} from './model';
import { PairingPage, type PairingPageActions } from './PairingPage';

/** An assistant that has not replied by now probably never will without help. */
export const NO_REPLY_MS = 120_000;
const COPIED_MS = 1_200;
/** The page a person can open on the computer instead of typing the command. */
export const COMPUTER_ADDRESS = 'clawket.ai';

export type ConnectSend = 'message' | 'command';

export type ConnectScreenProps = Readonly<{
  backendKind: PairableBackendKind;
  status: OnboardingStatus;
  actions: PairingPageActions;
  stageNote?: string;
  version?: string;
  preview?: boolean;
  /** Resolves false when the person closed the share sheet without sending. */
  onShare: (text: string, what: ConnectSend) => Promise<boolean>;
  onCopy: (text: string, what: ConnectSend) => Promise<void>;
  onOpenCustomConnection?: () => void;
  onInstallGuideOpened?: (backendKind: InstallableBackendKind) => void;
  onInstallCopy?: AgentInstallSheetProps['onCopy'];
  onOpenWindowsInstall?: AgentInstallSheetProps['onOpenWindowsGuide'];
  /** Design gallery only: start after the message was sent, or once nobody replied. */
  initialSentAt?: number;
  initialMode?: 'assistant' | 'terminal';
}>;

/**
 * One page, two ways to run the same command: the assistant runs it, or the person does. Switching
 * between them, and from sending to waiting, crossfades inside the same space; the cells below are
 * always there because the reply can arrive at any moment.
 */
export function ConnectScreen({
  backendKind, status, actions, stageNote, version, preview = false, onShare, onCopy, onOpenCustomConnection,
  onInstallGuideOpened, onInstallCopy, onOpenWindowsInstall, initialSentAt, initialMode,
}: ConnectScreenProps): React.JSX.Element {
  const { t } = useTranslation('config');
  const assistant = isAssistant(backendKind);
  const [mode, setMode] = useState<'assistant' | 'terminal'>(initialMode ?? (assistant ? 'assistant' : 'terminal'));
  const [sentAt, setSentAt] = useState<number | null>(initialSentAt ?? null);
  const [engine, setEngine] = useState<LocalModelEngine>('llamacpp');
  const [installing, setInstalling] = useState(false);
  const [installRevision, setInstallRevision] = useState(0);
  // The Registry can name another Agent for the code; the page then belongs to that Agent.
  const shownKind = useRef(backendKind);
  if (shownKind.current !== backendKind) {
    shownKind.current = backendKind;
    setMode(assistant ? 'assistant' : 'terminal');
    setSentAt(null);
  }
  const byAssistant = assistant && mode === 'assistant';
  const command = buildPairingCommand(backendKind, { version, preview, engine });
  const message = buildPairingMessage(t, command);
  const name = agentName(backendKind, t);
  const share = async (text: string, what: ConnectSend) => {
    if (await onShare(text, what) && what === 'message') setSentAt(Date.now());
  };
  const noReply = useNoReply(byAssistant ? sentAt : null);
  const runItMyself = () => setMode('terminal');
  const installable = backendKind === 'local-model' ? undefined : backendKind;
  return (
    <>
      <PairingPage testID="onboarding-connect" title={name} status={status} actions={actions} stageNote={stageNote}
        letters={backendKind === 'hermes'} onAskAgain={byAssistant ? () => { actions.onEdit(); void share(message, 'message'); } : undefined}
        footer={<View style={styles.links}>
          <Button testID="onboarding-scan" variant="text" multiline label={t('Scan a QR code')} onPress={actions.onScan} />
          {byAssistant
            // Once nobody answered, this way out moves up to where the person is looking.
            ? noReply ? null : <Button testID="onboarding-run-myself" variant="text" multiline label={t('Run it on the computer myself')} onPress={runItMyself} />
            : assistant ? <Button testID="onboarding-ask-assistant" variant="text" multiline label={t('Let the assistant do it')} onPress={() => setMode('assistant')} />
              : installable ? <Button testID="onboarding-install" variant="text" multiline label={t('Don’t have {{name}}?', { name })} onPress={() => {
                onInstallGuideOpened?.(installable);
                setInstallRevision((revision) => revision + 1);
                setInstalling(true);
              }} /> : null}
          {backendKind === 'openclaw' && !byAssistant && onOpenCustomConnection
            ? <Button testID="onboarding-custom-connection" variant="text" multiline label={t('Local or custom connection')} onPress={onOpenCustomConnection} /> : null}
        </View>}>
        <PageIntro title={byAssistant ? t('Let your assistant connect') : t('Run this on your computer')} />
        <Swap stateKey={byAssistant ? sentAt === null ? 'message' : 'waiting' : 'terminal'}>
          {byAssistant && sentAt !== null
            ? <Waiting noReply={noReply} onAgain={() => { void share(message, 'message'); }} onRunMyself={runItMyself} />
            : byAssistant
              ? <Send text={message} command={command} what="message" primary={t('Send to it')} onShare={share}
                  onCopy={async (text, what) => { await onCopy(text, what); }} onCopied={() => setSentAt(Date.now())} />
              : <Send text={command} command={command} what="command" primary={t('Send the command to my computer')} onShare={share} onCopy={onCopy}
                  before={backendKind === 'local-model' ? <EngineChoice engine={engine} onChange={setEngine} /> : undefined}
                  hint={backendKind === 'pi' ? t('Open Terminal in your project folder and run this command.')
                    : t('Or open {{address}} on the computer and follow along.', { address: COMPUTER_ADDRESS })} />}
        </Swap>
      </PairingPage>
      {installable ? <AgentInstallSheet backendKind={installable} label={name} visible={installing} revision={installRevision}
        onClose={() => setInstalling(false)} onInstalled={() => setInstalling(false)} onCopy={onInstallCopy} onOpenWindowsGuide={onOpenWindowsInstall} /> : null}
    </>
  );
}

/** Crossfades its content and never gets shorter, so the cells below stay where the thumb left them. */
function Swap({ stateKey, children }: Readonly<{ stateKey: string; children: React.ReactNode }>): React.JSX.Element {
  const [height, setHeight] = useState(0);
  const first = useRef(stateKey);
  const moved = useRef(false);
  if (first.current !== stateKey) moved.current = true;
  return (
    <View testID="onboarding-swap" style={{ minHeight: height }} onLayout={({ nativeEvent }) => setHeight((current) => Math.max(current, Math.floor(nativeEvent.layout.height)))}>
      <Animated.View key={stateKey} style={styles.fill} entering={moved.current ? FadeIn.duration(Motion.duration.normal) : undefined}
        exiting={FadeOut.duration(Motion.duration.fast)}>{children}</Animated.View>
    </View>
  );
}

function Send({ text, command, what, primary, before, hint, onShare, onCopy, onCopied }: Readonly<{
  text: string;
  command: string;
  what: ConnectSend;
  primary: string;
  before?: React.ReactNode;
  hint?: string;
  onShare: (text: string, what: ConnectSend) => Promise<void>;
  onCopy: (text: string, what: ConnectSend) => Promise<void>;
  onCopied?: () => void;
}>): React.JSX.Element {
  const { t } = useTranslation('config');
  const { theme: { colors } } = useAppTheme();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const copy = async () => {
    await onCopy(text, what);
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => { setCopied(false); onCopied?.(); }, COPIED_MS);
  };
  const lines = text.split(command);
  return (
    <View style={styles.send}>
      {before}
      <View testID="onboarding-quote" accessible accessibilityLabel={text} style={[styles.card, { backgroundColor: colors.surfaceFloating }]}>
        {lines[0].trim() ? <Text style={[styles.quote, { color: colors.ink }]}>{lines[0].trim()}</Text> : null}
        <Text style={[styles.command, { color: lines.length > 1 && lines[0].trim() ? colors.inkSecondary : colors.ink }]}>{command}</Text>
        {lines[1]?.trim() ? <Text style={[styles.quote, { color: colors.ink }]}>{lines[1].trim()}</Text> : null}
      </View>
      <View>
        <Button testID="onboarding-share" size="lg" multiline label={primary} onPress={() => { void onShare(text, what); }} />
        <Button testID="onboarding-copy" variant="text" multiline label={copied ? t('Copied') : t('Copy')} accessibilityLiveRegion="polite" onPress={() => { void copy(); }} />
      </View>
      {hint ? <Text style={[styles.hint, { color: colors.inkSecondary }]}>{hint}</Text> : null}
    </View>
  );
}

function EngineChoice({ engine, onChange }: Readonly<{ engine: LocalModelEngine; onChange: (engine: LocalModelEngine) => void }>): React.JSX.Element {
  const { t } = useTranslation('config');
  const { theme: { colors } } = useAppTheme();
  // Each hint names the precondition the command cannot check before it runs.
  const engines: Array<{ key: LocalModelEngine; label: string; hint: string }> = [
    { key: 'llamacpp', label: t('llama.cpp'), hint: t('Start llama-server first (default port 8080), then run this in Terminal.') },
    { key: 'ollama', label: t('Ollama'), hint: t('Make sure Ollama is running, then run this in Terminal.') },
    { key: 'openai-compatible', label: t('Other'), hint: t('Point --base-url at any OpenAI-compatible server, like LM Studio or vLLM, then run this in Terminal.') },
  ];
  return (
    <View style={styles.engines}>
      <SegmentedTabs testID="onboarding-local-model-engine" size="sm" tabs={engines} active={engine} onSwitch={onChange} />
      <Text testID="onboarding-command-hint" style={[styles.hint, { color: colors.inkSecondary }]}>{engines.find((item) => item.key === engine)?.hint}</Text>
    </View>
  );
}

function Waiting({ noReply, onAgain, onRunMyself }: Readonly<{ noReply: boolean; onAgain: () => void; onRunMyself: () => void }>): React.JSX.Element {
  const { t } = useTranslation('config');
  const { theme: { colors } } = useAppTheme();
  const reducedMotion = useReducedMotion();
  return (
    <View testID="onboarding-waiting" style={[styles.card, styles.waiting, { backgroundColor: colors.surfaceFloating }]}>
      <View style={styles.cat} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        {reducedMotion ? <Companion pose="connecting" size={72} /> : <CompanionScene scene="listen" phase="wait" compact surface={colors.surface} />}
      </View>
      <View accessible accessibilityLiveRegion="polite" style={styles.waitingCopy}>
        <Text style={[styles.waitingTitle, { color: colors.ink }]}>{t('Waiting for its reply')}</Text>
        <Text testID="onboarding-waiting-hint" style={[styles.waitingHint, { color: colors.inkSecondary }]}>
          {noReply ? t('Still nothing? It may be waiting for you to approve the command.') : t('It will send you a link. Tap it and you’re connected.')}
        </Text>
      </View>
      {noReply
        ? <Button testID="onboarding-run-myself" variant="secondary" multiline label={t('Run it on the computer myself')} onPress={onRunMyself} />
        : <Button testID="onboarding-send-again" variant="text" multiline label={t('Send again')} onPress={onAgain} />}
    </View>
  );
}

/** True once a sent message has had no answer for `NO_REPLY_MS`, counting the time spent in another app. */
function useNoReply(sentAt: number | null): boolean {
  const [now, setNow] = useState(() => Date.now());
  const check = useCallback(() => setNow(Date.now()), []);
  useEffect(() => {
    if (sentAt === null) return undefined;
    check();
    const timer = setTimeout(check, Math.max(0, sentAt + NO_REPLY_MS - Date.now()));
    const listener = AppState.addEventListener('change', (state) => { if (state === 'active') check(); });
    return () => { clearTimeout(timer); listener?.remove(); };
  }, [check, sentAt]);
  return sentAt !== null && now - sentAt >= NO_REPLY_MS;
}

const styles = StyleSheet.create({
  fill: { flexGrow: 1 },
  send: { gap: Space.md },
  card: { borderRadius: Radius.xl, padding: Space.lg, gap: Space.md },
  quote: { fontSize: FontSize.body, lineHeight: LineHeight.body },
  command: { fontSize: FontSize.caption, lineHeight: LineHeight.caption, fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace' },
  hint: { fontSize: FontSize.secondary, lineHeight: LineHeight.secondary },
  engines: { gap: Space.md },
  waiting: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', gap: Space.lg },
  cat: { alignItems: 'center', justifyContent: 'center' },
  waitingCopy: { alignItems: 'center', gap: Space.xs },
  waitingTitle: { fontSize: FontSize.body, lineHeight: LineHeight.body, fontWeight: FontWeight.semibold, textAlign: 'center' },
  waitingHint: { fontSize: FontSize.secondary, lineHeight: LineHeight.secondary, textAlign: 'center' },
  links: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', columnGap: Space.xs },
});
