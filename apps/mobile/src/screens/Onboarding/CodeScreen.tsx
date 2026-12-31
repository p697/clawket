import React from 'react';
import { ScanLine } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/Button';
import { PageIntro } from '../../components/ui/SetupPrimitives';
import type { OnboardingStatus } from './model';
import { PairingPage, type PairingPageActions } from './PairingPage';

/** "I have a code": no Agent to choose first. The Registry says whose code it is, or the page asks. */
export function CodeScreen({ status, actions, stageNote, onDesktop }: Readonly<{
  status: OnboardingStatus;
  actions: PairingPageActions;
  stageNote?: string;
  onDesktop?: () => void;
}>): React.JSX.Element {
  const { t } = useTranslation('config');
  return (
    <PairingPage testID="onboarding-code" status={status} actions={actions} letters autoFocus stageNote={stageNote} footer={<>
      <Button testID="onboarding-scan" size="lg" multiline icon={ScanLine} label={t('Scan a QR code')} onPress={actions.onScan} style={{ alignSelf: 'stretch' }} />
      {onDesktop ? <Button testID="onboarding-desktop" variant="text" multiline label={t('Pair from Clawket on your computer')} onPress={onDesktop} /> : null}
    </>}>
      <PageIntro title={t('Enter pairing code')} />
    </PairingPage>
  );
}
