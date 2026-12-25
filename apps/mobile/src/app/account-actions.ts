import { Alert, Share } from 'react-native';
import { StackActions } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { CLAWKET_GITHUB_REPO_URL } from '../config/app-links';
import { publicAppLinks } from '../config/public';
import { getConnectionRuntime } from '../connection';
import i18n from '../i18n';
import type { AccountSettingsDetailSection, RootStackParamList } from '../navigation/root-stack';
import type { AccountSettingsAction, AccountSettingsSectionActionRequest } from '../screens/AccountSettings';
import { clearAccountCache, resetAccountDevice } from '../services/account-maintenance';
import { analyticsEvents } from '../services/analytics/events';
import { getAppUpdateAnnouncementPreview } from '../services/app-update-announcement';
import { requestManualAppReview } from '../services/auto-app-review';
import type { AppServices } from './services-context';

export const ACCOUNT_ACTION_SECTION: Readonly<Partial<Record<
  AccountSettingsAction,
  AccountSettingsDetailSection
>>> = Object.freeze({
  'help-center': 'help',
  'openclaw-docs': 'help',
  'hermes-docs': 'help',
  'release-notes': 'help',
  'openclaw-releases': 'help',
  'feedback': 'help',
  'share': 'community',
  'rate': 'community',
  'discord': 'community',
  'repository': 'about',
  'privacy': 'about',
  'terms': 'about',
  'preview-environment': 'developer',
  'design-system': 'developer',
  'preview-update-announcement': 'developer',
  'clear-cache': 'developer',
  'reset-device': 'developer',
});

/** Carries out one row of a settings section. */
export function handleAccountSectionAction(
  {
    announcementPresentation,
    connections,
    onDebugToggle,
    openExternalUrl,
    presentAnnouncement,
    presentPaywall,
    restorePurchases,
    setSimulateFreeAccount,
  }: AppServices,
  request: AccountSettingsSectionActionRequest,
  navigation: Pick<NativeStackNavigationProp<RootStackParamList>, 'navigate' | 'dispatch'>,
  showFirstRun: () => void,
): void {
  switch (request.action) {
    case 'set-debug-mode':
      onDebugToggle(request.enabled === true);
      // The developer-only simulation must not outlive the row that controls it.
      if (request.enabled !== true) setSimulateFreeAccount(false);
      return;
    case 'set-simulate-free-account':
      setSimulateFreeAccount(request.enabled === true);
      return;
    case 'view-pro':
      presentPaywall('settingsMembershipPreview', undefined, 'membership_card');
      return;
    case 'restore-purchases':
      void restorePurchases();
      return;
    case 'add-connection':
      navigation.navigate('Onboarding', { presentation: 'modal' });
      return;
    case 'chat-appearance':
      navigation.navigate('ChatAppearance');
      return;
    case 'release-notes':
      navigation.navigate('ReleaseNotes');
      return;
    case 'advanced-settings':
      navigation.dispatch(StackActions.push('AccountSettingsSection', { section: 'developer' }));
      return;
    case 'design-system':
      navigation.navigate('DesignSystem');
      return;
    case 'preview-update-announcement': {
      const preview = getAppUpdateAnnouncementPreview();
      if (preview && !announcementPresentation) presentAnnouncement(preview, 'debug_preview');
      return;
    }
    case 'help-center':
      navigation.navigate('HelpCenter');
      return;
    case 'openclaw-docs':
      openExternalUrl(publicAppLinks.docsUrl ?? 'https://docs.openclaw.ai');
      return;
    case 'hermes-docs':
      openExternalUrl('https://hermes-agent.nousresearch.com/docs/getting-started/quickstart');
      return;
    case 'openclaw-releases':
      openExternalUrl(publicAppLinks.openClawReleasesUrl);
      return;
    case 'feedback':
      openExternalUrl(publicAppLinks.supportEmail ? `mailto:${publicAppLinks.supportEmail}` : null);
      return;
    case 'discord':
      openExternalUrl(publicAppLinks.discordInviteUrl);
      return;
    case 'repository':
      openExternalUrl(CLAWKET_GITHUB_REPO_URL);
      return;
    case 'privacy':
      openExternalUrl(publicAppLinks.privacyPolicyUrl);
      return;
    case 'terms':
      openExternalUrl(publicAppLinks.termsOfUseUrl);
      return;
    case 'share':
      void Share.share({ message: CLAWKET_GITHUB_REPO_URL });
      return;
    case 'rate':
      void requestManualAppReview().then((result) => {
        analyticsEvents.appRatingTapped({ source: 'config_support', result });
        if (result === 'unavailable' || result === 'error') {
          Alert.alert(
            i18n.t('Unable to open rating', { ns: 'config' }),
            i18n.t('Rating is temporarily unavailable on this device. Please try again later.', {
              ns: 'config',
            }),
          );
        }
      });
      return;
    case 'clear-cache':
      void clearAccountCache().then(() => {
        Alert.alert(
          i18n.t('Done', { ns: 'common' }),
          i18n.t('Cache cleared.', { ns: 'config' }),
        );
      }).catch(() => Alert.alert(i18n.t('Error', { ns: 'common' })));
      return;
    case 'reset-device':
      void (async () => {
        const runtime = getConnectionRuntime();
        await resetAccountDevice({
          connectionIds: connections.connections.map((connection) => connection.id),
          removeConnection: (connectionId) => runtime.removeConnection(connectionId),
        });
        showFirstRun();
      })();
      return;
    default:
      return;
  }
}
