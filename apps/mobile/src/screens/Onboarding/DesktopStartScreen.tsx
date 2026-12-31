import React, { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { ArrowUpRight, ScanLine } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/Button';
import { Banner } from '../../components/ui/Banner';
import { FormStep, PageIntro } from '../../components/ui/SetupPrimitives';
import { CLAWKET_GITHUB_REPO_URL } from '../../config/app-links';
import { useAppTheme } from '../../theme';
import { FontSize, LineHeight, Space } from '../../theme/tokens';
import { openExternalUrl } from '../../utils/openExternalUrl';
import { desktopPairingLabels } from '../../web-access/desktop-review';
import { DesktopCode } from './DesktopCode';
import { SetupPage } from './SetupPage';

/** Pairing several Agents from Clawket on the computer; one of the other ways in. */
export function DesktopStartScreen({ onScan, onTicket, readClipboard, onBack }: Readonly<{
  onScan: () => void;
  onTicket: (key: string) => void;
  readClipboard: () => Promise<string>;
  onBack: () => void;
}>): React.JSX.Element {
  const { t } = useTranslation('config');
  const { theme: { colors } } = useAppTheme();
  const [linkFailed, setLinkFailed] = useState(false);
  const copy = [styles.copy, { color: colors.inkSecondary }];
  return (
    <SetupPage testID="onboarding-desktop-page" onBack={onBack} anchored={(measure) => (
      <View style={styles.code}>
        <Text style={copy}>{t('Copy the full code starting with CKD1- on your computer and paste it here within 90 seconds.')}</Text>
        <DesktopCode readClipboard={readClipboard} onSubmit={onTicket} disabled={false} onFocus={measure} />
      </View>
    )}>
      <PageIntro title={t('Open Clawket on your computer')} />
      {linkFailed ? <Banner tone="bad" message={t('Please try again later.', { ns: 'common' })} /> : null}
      <View style={styles.steps}>
        <FormStep number="01" title={t('Connect at least one agent first.')}>
          <Button testID="onboarding-desktop-guide" variant="card" icon={ArrowUpRight} multiline accessibilityRole="link" label={t('Desktop setup guide')}
            onPress={() => { setLinkFailed(false); void openExternalUrl(`${CLAWKET_GITHUB_REPO_URL}/blob/main/docs/4.0/desktop-setup.md`, () => setLinkFailed(true)); }} />
        </FormStep>
        <FormStep number="02" title={t('Create a pairing code')}>
          <Text style={copy}>{t('At the bottom left, open {{devices}} → {{phone}}. Choose your agents and click {{generate}}.', desktopPairingLabels)}</Text>
          <Button testID="onboarding-scan" size="lg" multiline icon={ScanLine} label={t('Scan a QR code')} onPress={onScan} />
        </FormStep>
      </View>
    </SetupPage>
  );
}

const styles = StyleSheet.create({
  steps: { gap: Space.xl },
  code: { gap: Space.md, paddingTop: Space.xl },
  copy: { fontSize: FontSize.secondary, lineHeight: LineHeight.secondary },
});
