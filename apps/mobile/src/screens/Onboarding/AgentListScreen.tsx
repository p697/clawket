import React, { Fragment } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/Button';
import { PlatformMark } from '../../components/ui/PlatformMark';
import { PageIntro } from '../../components/ui/SetupPrimitives';
import { SettingsDivider, SettingsGroup, SettingsRow } from '../../components/ui/SettingsGroup';
import { agentName, OTHER_AGENTS, type PairableBackendKind } from './model';
import { SetupPage } from './SetupPage';

/** The quiet second list. Pairing through Clawket on the computer is the other way in, not a sixth Agent. */
export function AgentListScreen({ onChoose, onDesktop, onBack }: Readonly<{
  onChoose: (backendKind: PairableBackendKind) => void;
  onDesktop?: () => void;
  onBack: () => void;
}>): React.JSX.Element {
  const { t } = useTranslation('config');
  return (
    <SetupPage testID="onboarding-agents" onBack={onBack} footer={onDesktop
      ? <Button testID="onboarding-desktop" variant="text" multiline label={t('Pair from Clawket on your computer')} onPress={onDesktop} /> : undefined}>
      <PageIntro title={t('Other agents')} />
      <SettingsGroup density="comfortable">
        {OTHER_AGENTS.map((kind, index) => (
          <Fragment key={kind}>
            {index > 0 ? <SettingsDivider inset="icon" /> : null}
            <SettingsRow testID={`onboarding-agent-${kind}`} title={agentName(kind, t)} showChevron
              leading={<PlatformMark platform={kind} balanced />} onPress={() => onChoose(kind)} />
          </Fragment>
        ))}
      </SettingsGroup>
    </SetupPage>
  );
}
