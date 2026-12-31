import React, { useState } from 'react';
import { ScrollView } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { X } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { FloatingButton } from '../../components/ui/FloatingButton';
import { FlowHeader } from '../../components/ui/SetupPrimitives';
import { SettingsDivider, SettingsGroup, SettingsRow } from '../../components/ui/SettingsGroup';
import { useAppTheme } from '../../theme';
import { Space } from '../../theme/tokens';
import { AgentListScreen } from './AgentListScreen';
import { CodeScreen } from './CodeScreen';
import { ConnectScreen, NO_REPLY_MS } from './ConnectScreen';
import { DesktopStartScreen } from './DesktopStartScreen';
import { DoorwayScreen } from './DoorwayScreen';
import type { OnboardingStatus, PairableBackendKind } from './model';
import { NoAssistantScreen } from './NoAssistantScreen';
import type { PairingFailure, PairingFailureKind } from './pairing-failure';
import type { PairingPageActions } from './PairingPage';

const FAILURES: readonly PairingFailureKind[] = [
  'not_found', 'expired', 'used', 'unrecognized', 'no_code', 'broken_link', 'wrong_qr', 'computer', 'network', 'busy', 'server',
  'preview', 'environment', 'not_saved',
];
const SCENES = [
  'doorway', 'agents', 'no-assistant', 'code', 'desktop', 'message', 'waiting', 'no-reply', 'terminal', 'hermes', 'codex', 'pi', 'local-model',
  'connecting', 'corrected', 'connected', 'offline', ...FAILURES,
] as const;
type Scene = (typeof SCENES)[number];

const isFailure = (scene: Scene): scene is PairingFailureKind => (FAILURES as readonly string[]).includes(scene);

function statusOf(scene: Scene): OnboardingStatus {
  if (scene === 'connecting' || scene === 'corrected') return { kind: 'connecting', phase: 'pairing' };
  if (scene === 'connected') return { kind: 'connecting', phase: 'ready' };
  if (scene === 'offline') return { kind: 'offline' };
  if (isFailure(scene)) return { kind: 'error', failure: { kind: scene, method: scene === 'broken_link' ? 'link' : 'code' } satisfies PairingFailure };
  return { kind: 'idle' };
}

/** Design gallery only: every state of pairing with sample data. Nothing here connects, sends or copies. */
export function OnboardingGallery({ onClose }: Readonly<{ onClose: () => void }>): React.JSX.Element {
  const { t } = useTranslation('config');
  const { theme } = useAppTheme();
  const insets = useSafeAreaInsets();
  const [scene, setScene] = useState<Scene>();
  const [status, setStatus] = useState<OnboardingStatus>({ kind: 'idle' });
  const show = (next: Scene) => { setScene(next); setStatus(statusOf(next)); };
  const close = () => setScene(undefined);
  if (!scene) {
    return (
      <ScrollView testID="onboarding-gallery" style={{ backgroundColor: theme.colors.canvasGrouped }}
        contentContainerStyle={{ paddingTop: insets.top, paddingBottom: insets.bottom + Space.xl, paddingHorizontal: Space.lg }}>
        <FlowHeader testID="onboarding-gallery-back" title={t('Preview')} onBack={onClose} />
        <SettingsGroup>
          {SCENES.map((item, index) => (
            <React.Fragment key={item}>
              {index ? <SettingsDivider /> : null}
              <SettingsRow testID={`onboarding-gallery-${item}`} title={item} onPress={() => show(item)} />
            </React.Fragment>
          ))}
        </SettingsGroup>
      </ScrollView>
    );
  }
  const idle = () => setStatus({ kind: 'idle' });
  const refuse = () => setStatus({ kind: 'error', failure: { kind: 'expired', method: 'code' } });
  const actions: PairingPageActions = {
    onText: refuse, onNothingFound: () => setStatus({ kind: 'error', failure: { kind: 'no_code', method: 'code' } }), onEdit: idle, onRetry: idle, onScan: idle,
    onChooseAgent: idle, readClipboard: async () => '123456', onBack: close,
  };
  switch (scene) {
    case 'doorway': return (
      <DoorwayScreen onAssistant={(kind) => show(kind === 'hermes' ? 'hermes' : 'message')} onOthers={() => show('agents')} onHaveCode={() => show('code')}
        onNoAssistant={() => show('no-assistant')}
        headerRight={<FloatingButton icon={X} appearance="plain" onPress={close} accessibilityLabel={t('Close', { ns: 'common' })} />} />
    );
    case 'agents': return <AgentListScreen onBack={close} onDesktop={() => show('desktop')} onChoose={() => show('codex')} />;
    case 'no-assistant': return <NoAssistantScreen onBack={close} onShare={async () => {}} />;
    case 'desktop': return <DesktopStartScreen onBack={close} onScan={() => {}} onTicket={() => {}} readClipboard={async () => ''} />;
    case 'code': case 'unrecognized': return <CodeScreen status={status} actions={actions} onDesktop={() => show('desktop')} />;
    default: {
      const kind: PairableBackendKind = scene === 'hermes' || scene === 'codex' || scene === 'pi' || scene === 'local-model' ? scene : 'openclaw';
      const waited = scene === 'waiting' ? 0 : scene === 'no-reply' || isFailure(scene) ? NO_REPLY_MS : undefined;
      return <ConnectScreen key={scene} backendKind={kind} status={status} actions={actions} initialMode={scene === 'terminal' ? 'terminal' : undefined}
        stageNote={scene === 'corrected' ? t('Connecting to {{name}} instead', { name: 'Hermes' }) : undefined}
        initialSentAt={waited === undefined ? undefined : Date.now() - waited} onShare={async () => true} onCopy={async () => {}} onOpenCustomConnection={() => {}} />;
    }
  }
}
