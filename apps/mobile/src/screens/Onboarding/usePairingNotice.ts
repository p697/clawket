import { useTranslation } from 'react-i18next';
import type { CodePanelNotice } from './CodePanel';
import type { PairingFailure } from './pairing-failure';

/** What a failed pairing can offer. A page leaves out what it cannot do. */
export type PairingNoticeActions = Readonly<{
  /** The same code or link again; it is still good. */
  onRetry: () => void;
  /** Empty the cells and type another code. */
  onRetype: () => void;
  onScan: () => void;
  /** Ask the assistant once more; only on a page that has a message to send. */
  onAskAgain?: () => void;
  /** Say which Agent printed the code. */
  onChooseAgent: () => void;
}>;

/** One sentence and one action per failure, in the words of the person holding the phone. */
export function usePairingNotice(failure: PairingFailure | undefined, actions: PairingNoticeActions): CodePanelNotice | undefined {
  const { t } = useTranslation('config');
  if (!failure) return undefined;
  const scanned = failure.method === 'scan';
  const retry = { label: t('Retry', { ns: 'common' }), onPress: actions.onRetry };
  const retype = scanned ? { label: t('Scan again'), onPress: actions.onScan } : { label: t('Type again'), onPress: actions.onRetype };
  const another = scanned ? retype
    : actions.onAskAgain ? { label: t('Ask for a new one'), onPress: actions.onAskAgain } : { label: t('Enter a new one'), onPress: actions.onRetype };
  const link = failure.method === 'link';
  switch (failure.kind) {
    case 'not_found': return { message: t('No such code. Check it once more.'), action: retype };
    case 'expired': return { message: link ? t('This link has expired.') : t('This code has expired.'), action: another };
    case 'used': return { message: link ? t('This link has already been used.') : t('This code has already been used.'), action: another };
    // The page already tried the Agent the Registry named, so a second mismatch is as unexplained as the old answer.
    case 'other_backend':
    case 'unrecognized': return { message: t('Couldn’t find this code. It may have expired, or belong to another agent.'), action: { label: t('Choose the agent'), onPress: actions.onChooseAgent } };
    case 'no_code': return { message: t('No link or code in what you pasted.'), action: retype };
    case 'broken_link': return { message: t('This link is cut short. Copy all of it.'), action: retype };
    case 'wrong_qr': return { message: t('This QR code isn’t for pairing.'), action: { label: t('Scan again'), onPress: actions.onScan } };
    case 'computer': return { message: t('Your computer didn’t answer. Check that it’s awake.'), action: retry };
    case 'network': return { message: t('Couldn’t get online. Check your network.'), action: retry };
    case 'busy': return { message: t('Too many tries. Wait a few minutes.') };
    case 'server': return { message: t('Something went wrong on our side.'), action: retry };
    case 'preview': return { message: t('Enable Debug Mode before pairing with the Preview environment.') };
    case 'environment': return { message: t('Pairing environment does not match. Use the command shown on this page.') };
    case 'not_saved': return { message: t('Could not save this connection. Try again.'), action: retry };
  }
}
