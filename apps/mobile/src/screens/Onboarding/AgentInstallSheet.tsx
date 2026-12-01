import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useAppTheme } from '../../theme';
import { FontSize, FontWeight, LineHeight, Space } from '../../theme/tokens';
import { Button } from '../../components/ui/Button';
import { CommandBlock, FormStep } from '../../components/ui/SetupPrimitives';
import { SegmentedTabs } from '../../components/ui/SegmentedTabs';
import { Sheet } from '../../components/ui/Sheet';
import {
  AGENT_INSTALL_GUIDES,
  formatDisplayUrl,
  getInstallMethods,
  type InstallableBackendKind,
  type InstallMethod,
} from './install-guide';

type MaybePromise<T> = T | Promise<T>;

/** What a copy put on the clipboard, for analytics: the desktop download link or the terminal installer. */
export type InstallCopyKind = 'download_link' | 'install';

export type AgentInstallSheetProps = Readonly<{
  /** The product whose steps are shown; kept while the sheet slides away. */
  backendKind: InstallableBackendKind | null;
  label: string;
  visible: boolean;
  /** Bumped on every open: the sheet starts again on its recommended method. */
  revision: number;
  onClose: () => void;
  /** "I've installed it": the sheet closes and the product's pairing guide opens after it. */
  onInstalled: (backendKind: InstallableBackendKind) => void;
  onCopy?: (text: string, kind: InstallCopyKind, backendKind: InstallableBackendKind) => MaybePromise<void>;
  onOpenWindowsGuide?: (backendKind: InstallableBackendKind) => void;
}>;

const COPY_FEEDBACK_MS = 1500;

export function AgentInstallSheet({
  backendKind,
  label,
  visible,
  revision,
  onClose,
  onInstalled,
  onCopy,
  onOpenWindowsGuide,
}: AgentInstallSheetProps): React.JSX.Element {
  const { t } = useTranslation('config');
  // Navigation waits for the sheet to leave, so the guide never opens under it.
  const installedRef = useRef<InstallableBackendKind | null>(null);
  const close = useCallback(() => { installedRef.current = null; onClose(); }, [onClose]);
  return (
    <Sheet testID="onboarding-install-sheet" visible={visible} onClose={close}
      onAfterClose={() => {
        const installed = installedRef.current;
        installedRef.current = null;
        if (installed) onInstalled(installed);
      }}
      closeAccessibilityLabel={t('Close', { ns: 'common' })} title={t('Install {{backend}}', { backend: label })}>
      {backendKind ? <InstallSteps key={`${backendKind}:${revision}`} backendKind={backendKind} label={label} onCopy={onCopy}
        onOpenWindowsGuide={onOpenWindowsGuide}
        onInstalled={() => { installedRef.current = backendKind; onClose(); }} /> : null}
    </Sheet>
  );
}

function InstallSteps({
  backendKind,
  label,
  onCopy,
  onOpenWindowsGuide,
  onInstalled,
}: Readonly<{
  backendKind: InstallableBackendKind;
  label: string;
  onCopy?: AgentInstallSheetProps['onCopy'];
  onOpenWindowsGuide?: AgentInstallSheetProps['onOpenWindowsGuide'];
  onInstalled: () => void;
}>): React.JSX.Element {
  const { t } = useTranslation('config');
  const { theme } = useAppTheme();
  const styles = useMemo(() => createStyles(theme.colors), [theme.colors]);
  const guide = AGENT_INSTALL_GUIDES[backendKind];
  const methods = getInstallMethods(backendKind);
  const [method, setMethod] = useState<InstallMethod>(methods[0]);
  const [copied, setCopied] = useState<InstallMethod | null>(null);
  const [failed, setFailed] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);
  const copy = (text: string, kind: InstallCopyKind, copiedMethod: InstallMethod) => {
    if (!onCopy) return;
    setFailed(false);
    void Promise.resolve(onCopy(text, kind, backendKind)).then(() => {
      setCopied(copiedMethod);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => { timerRef.current = null; setCopied(null); }, COPY_FEEDBACK_MS);
    }, () => setFailed(true));
  };
  const tabs = useMemo(() => [
    { key: 'desktop' as const, label: t('Desktop app') },
    { key: 'cli' as const, label: t('Command line') },
  ], [t]);
  const desktop = method === 'desktop' && guide.desktopUrl ? guide.desktopUrl : null;
  const { finish, finishNote } = resolveFinishStep(t, backendKind, desktop !== null);
  const desktopNote = backendKind === 'codex'
    ? t('Codex comes with the ChatGPT desktop app. Mac only for now.')
    : backendKind === 'deepseek-harness' ? t('Mac only for now.')
      : t('For Mac and Windows');

  return (
    <View style={styles.body}>
      <Text style={styles.intro}>{t('Clawket connects to {{backend}} on your computer, so install it there first.', { backend: label })}</Text>
      {methods.length > 1 ? <SegmentedTabs testID="onboarding-install-method" tabs={tabs} active={method} onSwitch={setMethod} /> : null}
      {desktop ? <FormStep number="01" title={t('Open the download page in your computer’s browser')}>
        <CommandBlock stacked testID="onboarding-install-link" copyTestID="onboarding-install-copy" command={formatDisplayUrl(desktop)}
          accessibilityLabel={t('Download page')} copyAccessibilityLabel={t('Copy link')} footer={desktopNote}
          copied={copied === 'desktop'} onCopy={onCopy ? () => copy(desktop, 'download_link', 'desktop') : undefined} />
      </FormStep> : <FormStep number="01" title={t('Run in your computer’s terminal')}>
        <CommandBlock stacked testID="onboarding-install-command" copyTestID="onboarding-install-copy" command={guide.command}
          accessibilityLabel={t('Install command')} footer={guide.unixOnly ? t('For macOS and Linux') : t('Requires Node.js on your computer')}
          copied={copied === 'cli'} onCopy={onCopy ? () => copy(guide.command, 'install', 'cli') : undefined} />
        {guide.windowsGuideUrl && onOpenWindowsGuide ? <Button testID="onboarding-install-windows" label={t('Installing on Windows')} variant="text" size="sm"
          style={styles.windows} onPress={() => onOpenWindowsGuide(backendKind)} /> : null}
      </FormStep>}
      <FormStep number="02" title={finish}>
        {finishNote ? <Text style={styles.note}>{finishNote}</Text> : null}
      </FormStep>
      {failed ? <Text testID="onboarding-install-error" style={styles.error}>{t('Please try again later.', { ns: 'common' })}</Text> : null}
      <Button testID="onboarding-install-done" label={t('I’ve installed it')} variant="primary" onPress={onInstalled} />
    </View>
  );
}

/** Step 02: what to open and sign in to, which differs between a desktop app and its CLI. */
function resolveFinishStep(
  t: ReturnType<typeof useTranslation>['t'],
  backendKind: InstallableBackendKind,
  desktop: boolean,
): { finish: string; finishNote?: string } {
  switch (backendKind) {
    case 'codex':
      return { finish: desktop ? t('Open ChatGPT, sign in, then open Codex') : t('Run codex and sign in with ChatGPT') };
    case 'claude-code':
      return desktop
        ? { finish: t('Open Claude, sign in, and click Code once'), finishNote: t('Opening Code the first time installs Claude Code.') }
        : { finish: t('Run claude and sign in with your Claude account') };
    case 'pi':
      return { finish: t('Run pi in your project folder, then type /login') };
    case 'deepseek-harness':
      return { finish: desktop ? t('Open DeepSeek Harness and sign in') : t('Run dsh web once and sign in') };
    case 'hermes':
      return { finish: t('Run hermes setup and choose a model') };
    case 'openclaw':
      return { finish: t('Finish the setup it starts') };
  }
}

function createStyles(colors: ReturnType<typeof useAppTheme>['theme']['colors']) {
  return StyleSheet.create({
    body: { paddingHorizontal: Space.xl, paddingBottom: Space.md, gap: Space.xl },
    intro: { color: colors.inkSecondary, fontSize: FontSize.secondary, lineHeight: LineHeight.secondary, fontWeight: FontWeight.regular },
    note: { color: colors.inkSecondary, fontSize: FontSize.caption, lineHeight: LineHeight.caption, fontWeight: FontWeight.regular },
    error: { color: colors.bad, fontSize: FontSize.caption, lineHeight: LineHeight.caption, fontWeight: FontWeight.regular },
    windows: { alignSelf: 'flex-start' },
  });
}
