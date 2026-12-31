import React, { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, Text } from 'react-native';
import { useTranslation } from 'react-i18next';
import { BottomSheetScrollView } from '@gorhom/bottom-sheet';
import { ChoiceRow } from '../../components/ui/SetupPrimitives';
import { PlatformMark } from '../../components/ui/PlatformMark';
import { Sheet } from '../../components/ui/Sheet';
import { useAppTheme } from '../../theme';
import { FontSize, LineHeight, Space } from '../../theme/tokens';
import { CodePanel, type CodePanelHandle } from './CodePanel';
import { ConnectingStage } from './ConnectingStage';
import { agentName, ASSISTANTS, OTHER_AGENTS, type OnboardingStatus, type PairableBackendKind } from './model';
import type { PairingText } from './pairing-text';
import { SetupPage, type SetupPageHandle } from './SetupPage';
import { usePairingNotice } from './usePairingNotice';

/** What every page with code cells hands to the route. */
export type PairingPageActions = Readonly<{
  onText: (text: PairingText) => void;
  onNothingFound: () => void;
  onEdit: () => void;
  onRetry: () => void;
  onScan: () => void;
  /** The Agent that printed the refused code; the same code is tried there. */
  onChooseAgent: (backendKind: PairableBackendKind) => void;
  readClipboard: () => Promise<string>;
  onBack: () => void;
}>;

const PICKER_SNAP_POINTS = ['80%', '90%'];

/** A page that can finish a pairing: its own content, the code cells, and the stage that covers both. */
export function PairingPage({ status, actions, letters, autoFocus, title, stageNote, onAskAgain, children, footer, testID }: Readonly<{
  status: OnboardingStatus;
  actions: PairingPageActions;
  letters: boolean;
  autoFocus?: boolean;
  title?: string;
  stageNote?: string;
  onAskAgain?: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
  testID: string;
}>): React.JSX.Element {
  const { t } = useTranslation('config');
  const { theme: { colors } } = useAppTheme();
  const page = useRef<SetupPageHandle>(null);
  const code = useRef<CodePanelHandle>(null);
  const [choosing, setChoosing] = useState(false);
  const busy = status.kind === 'connecting' || status.kind === 'offline';
  const failure = status.kind === 'error' ? status.failure : undefined;
  const { onEdit } = actions;
  const retype = useCallback(() => { onEdit(); code.current?.retype(); }, [onEdit]);
  const notice = usePairingNotice(failure, {
    onRetry: actions.onRetry, onScan: actions.onScan, onRetype: retype, onAskAgain, onChooseAgent: () => setChoosing(true),
  });
  // A failure is only useful where it can be read; the keyboard has closed by now.
  useEffect(() => {
    if (!failure) return undefined;
    const frame = requestAnimationFrame(() => page.current?.revealAnchor());
    return () => cancelAnimationFrame(frame);
  }, [failure]);
  return (
    <>
      <SetupPage ref={page} testID={testID} title={title} onBack={actions.onBack} covered={busy} footer={footer}
        stage={<ConnectingStage status={status} note={stageNote} onRetry={actions.onRetry} />}
        anchored={(measure) => (
          <CodePanel ref={code} letters={letters} busy={busy} notice={notice} autoFocus={autoFocus} onText={actions.onText}
            onNothingFound={actions.onNothingFound} onEdit={onEdit} readClipboard={actions.readClipboard} onFocus={measure} />
        )}>
        {children}
      </SetupPage>
      <Sheet testID="onboarding-agent-picker" visible={choosing && !busy} onClose={() => setChoosing(false)}
        closeAccessibilityLabel={t('Close', { ns: 'common' })} title={t('Choose the agent')} snapPoints={PICKER_SNAP_POINTS}>
        <BottomSheetScrollView contentContainerStyle={styles.picker} showsVerticalScrollIndicator={false}>
          <Text style={[styles.hint, { color: colors.inkSecondary }]}>{t('Choose the platform that printed your code.')}</Text>
          {[...ASSISTANTS, ...OTHER_AGENTS].map((kind) => (
            <ChoiceRow key={kind} testID={`onboarding-pick-${kind}`} leading={<PlatformMark platform={kind} balanced />} title={agentName(kind, t)}
              onPress={() => { setChoosing(false); actions.onChooseAgent(kind); }} />
          ))}
        </BottomSheetScrollView>
      </Sheet>
    </>
  );
}

const styles = StyleSheet.create({
  picker: { paddingHorizontal: Space.lg, paddingBottom: Space.xl },
  hint: { fontSize: FontSize.secondary, lineHeight: LineHeight.secondary, paddingBottom: Space.sm },
});
