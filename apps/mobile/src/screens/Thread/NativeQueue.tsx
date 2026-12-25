import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Keyboard, StyleSheet, Text, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { useTranslation } from 'react-i18next';
import { unsentSlashCommand, type AgentAdapter, type QueueReceipt } from '@clawket/agent-protocol';
import { getConnectionRuntime } from '../../connection';
import { draftCopy } from '../../chat/draft-copy';
import { generateId } from '../../services/gateway-auth';
import { Banner } from '../../components/ui/Banner';
import { Button } from '../../components/ui/Button';
import { Sheet } from '../../components/ui/Sheet';
import { FormTextInput } from '../../components/ui/FormTextInput';
import { useAppTheme } from '../../theme';
import { FontSize, LineHeight, Space } from '../../theme/tokens';
import { nativeQueueAdapter, ownsQueueEntry, queueEntry, type QueueTarget } from './native-queue';
import { DraftPreviewSheet } from './components/DraftRecoverySheet';

type Props = Readonly<{
  adapter: AgentAdapter | null;
  receiptAdapter?: AgentAdapter | null;
  showDraft?: boolean;
  conversationTitle?: string;
  onQueued: (sessionKey: string) => void;
  target: QueueTarget;
  bottomInset: number;
  enabled: boolean;
  children: React.ReactNode;
}>;

/** The normal composer stays read-only. Only this explicit, text-only action uses the desktop queue. */
export function NativeQueue(props: Props): React.JSX.Element {
  const { adapter: writer, receiptAdapter, target } = props;
  const adapter = writer && receiptAdapter && writer !== receiptAdapter ? null : writer ?? receiptAdapter;
  const owner = adapter ? queueEntry(adapter, target) : null;
  const previous = useRef<{ source: string; key: number } | null>(null);
  const changed = !!owner && previous.current?.source === owner.source && previous.current.key !== owner.entry.key;
  useLayoutEffect(() => {
    if (owner) previous.current = { source: owner.source, key: owner.entry.key };
  }, [owner]);
  // Never lend a native input, sheet callback or outstanding receipt to a new adapter.
  return owner ? <QueueForm key={owner.entry.key} {...props} owner={owner} changed={changed} /> : <>{props.children}</>;
}

function QueueForm({ adapter: writer, receiptAdapter = writer, showDraft, conversationTitle, onQueued, target, bottomInset, enabled, children, owner, changed }:
  Props & { owner: ReturnType<typeof queueEntry>; changed: boolean }) {
  const { t } = useTranslation(['chat', 'common']);
  const { theme } = useAppTheme();
  const [sheet, setSheet] = useState<object | null>(null);
  const openSheet = useRef<object | null>(null);
  const [alternatives, setAlternatives] = useState(false);
  const [showChange, setShowChange] = useState(changed);
  const [writingNext, setWritingNext] = useState(false);
  const [requestUnavailable, setRequestUnavailable] = useState(false);
  const { entry } = owner;
  // Save each keystroke synchronously in the owner, but let its UI update
  // batch with TextInput's native event count. A forced sync render inside
  // onChangeText can echo an older Android value over a rapid edit.
  const [state, setState] = useState(entry.read);
  useLayoutEffect(() => {
    const refresh = () => setState(entry.read());
    const unsubscribe = entry.subscribe(refresh);
    refresh();
    return unsubscribe;
  }, [entry]);
  const { draft, pending, saving = false, receipt } = state;
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = enabled;
    return () => { active.current = false; };
  }, [enabled]);
  const uncertain = !!pending && !writingNext && (!saving || receipt?.status === 'unknown');
  const queued = receipt?.status === 'queued';
  const adapter = uncertain ? receiptAdapter : writer;
  // The computer holds this conversation, so its settings cannot open from here either.
  const command = adapter && !uncertain && !saving
    ? unsentSlashCommand(draft, adapter.connection.backendKind, adapter.capabilities) : undefined;
  const currentSheet = () => active.current && !!sheet && openSheet.current === sheet;
  const close = () => { openSheet.current = null; setSheet(null); setWritingNext(false); setRequestUnavailable(false); };
  useEffect(() => { if (!enabled || !adapter) close(); }, [enabled, adapter]);
  const action = uncertain ? t('Check receipt') : t('Queue in original chat');
  const labels = draftCopy(t);
  const openLabel = uncertain ? action : draft ? labels.resume : labels.composeOriginal;
  const note = command ? t('This Agent does not support {{command}}.', { command })
    : requestUnavailable || receipt?.status === 'rejected' ? t('Could not queue this message. Check the original chat.')
    : pending && receipt?.status === 'unknown' ? t('Delivery unconfirmed. Check the original chat before sending again.')
      : queued ? t('Added to the queue on your computer.')
        : showChange ? t('Connection changed. Drafts and receipts stay with the original connection.')
        : t('Keep the desktop app open. Your message goes to this same conversation.');
  const owns = (operation: 'write' | 'receipt' | 'draft') => {
    if (!active.current) return false;
    const live = nativeQueueAdapter(getConnectionRuntime().getSnapshot(), target, operation);
    return ownsQueueEntry(owner, live, target);
  };
  const submit = async () => {
    if (!adapter || !currentSheet() || saving || entry.read() !== state
      || (!uncertain && (!draft.trim() || command)) || !owns(uncertain ? 'receipt' : 'write')) return;
    let request;
    try {
      request = uncertain ? pending : { id: generateId(), text: draft };
    } catch {
      // This draft never left the phone. The earlier receipt is still unresolved.
      setRequestUnavailable(true);
      return;
    }
    const sending = { draft: uncertain ? draft : '', pending: request, saving: true, receipt: uncertain ? receipt : undefined };
    if (!entry.replace(state, sending)) return;
    setRequestUnavailable(false);
    setWritingNext(false);
    let next: QueueReceipt = { status: 'unknown' };
    try {
      if (uncertain) {
        if (adapter.getQueueReceipt) next = await adapter.getQueueReceipt(target.sessionKey, request.id);
      } else if (adapter.queuePrompt) {
        next = await adapter.queuePrompt(target.sessionKey, request.text, request.id);
      }
    } catch { /* Inspect this exact request after a transport interruption. */ }
    // Finish only this adapter's request, even if its form is no longer on screen.
    const rejected = next.status === 'rejected' ? request.text : undefined;
    if (!entry.replace(sending, {
      draft: sending.draft || rejected || '',
      rejectedText: sending.draft ? rejected : undefined,
      pending: next.status === 'unknown' ? request : undefined,
      receipt: next,
    })) return;
    if (next.status === 'queued' && (owns('receipt') || owns('write'))) {
      onQueued(target.sessionKey);
      close();
    }
  };
  // The original application may release its writer while the user is
  // drafting. Offer only a copy, separate from the regular composer.
  const draftPreview = enabled && showDraft && !writer && receiptAdapter && !sheet && !saving && draft
    && (receipt?.status !== 'rejected' || state.rejectedText)
    ? <QueueDraft text={draft} canRead={() => entry.read() === state && owns('draft')} /> : null;
  // The desktop may release this conversation while a receipt read is in flight. Still
  // acknowledge the result beside the restored composer, without offering another write.
  if (!adapter) return <>
    {receiptAdapter && receipt && !uncertain ? <View style={styles.resolved}>
      <Banner message={note} tone={queued ? 'neutral' : 'bad'} actionLabel={t('Close', { ns: 'common' })}
        onAction={() => entry.replace(state, { draft })} />
      {!queued && draft ? <Text selectable numberOfLines={3} style={[styles.caption, { color: theme.colors.ink }]}>{state.rejectedText ?? draft}</Text> : null}
    </View> : null}
    {draftPreview}
    {children}
  </>;
  if (alternatives) return <>
    <Button label={t('Back', { ns: 'common' })} disabled={!enabled} variant="text" onPress={() => setAlternatives(false)} />
    {children}
  </>;
  const caption = <Text accessibilityLiveRegion="polite" style={[styles.caption, { color: theme.colors.inkSecondary }]}>{note}</Text>;
  const showingRequest = uncertain || saving ? pending : undefined;
  return <View style={[styles.body, { paddingBottom: Math.max(bottomInset, Space.lg) }]}>
    {caption}
    <Button testID="native-queue-open" label={openLabel} disabled={!enabled || saving} multiline
      onPress={() => {
        if (!active.current || entry.read() !== state || saving) return;
        if (queued) entry.replace(state, { draft });
        setShowChange(false);
        openSheet.current = {};
        setSheet(openSheet.current);
      }} />
    {draftPreview}
    {children ? <Button testID="native-queue-alternatives" label={t('Other options')} variant="text" disabled={!enabled || saving}
      onPress={() => setAlternatives(true)} /> : null}
    <Sheet visible={!!sheet && enabled} title={conversationTitle?.trim() || action} closeAccessibilityLabel={t('Close', { ns: 'common' })}
      testID="native-queue-sheet" contentStyle={styles.sheet} androidKeyboardInputMode="adjustPan"
      dismissOnBackdropPress={!saving} onClose={() => { if (currentSheet() && !entry.read().saving) close(); }}>
      {caption}
      {state.rejectedText ? <Text selectable numberOfLines={3} style={[styles.caption, { color: theme.colors.ink }]}>{state.rejectedText}</Text> : null}
      <FormTextInput testID="native-queue-message" bottomSheet multiline
        nativeEditSession={showingRequest ?? sheet ?? entry}
        value={showingRequest?.text ?? draft}
        editable={!saving && !uncertain} maxLength={128000} inputStyle={styles.input}
        placeholder={t('Message...')} accessibilityLabel={t('Message')}
        onChangeText={value => {
          const latest = entry.read();
          if (!currentSheet() || latest.saving || latest.pending !== pending || uncertain) return;
          setRequestUnavailable(false);
          entry.replace(latest, { ...latest, draft: value, receipt: pending || latest.rejectedText ? latest.receipt : undefined });
        }} />
      <Button testID="native-queue-submit" label={action} loading={saving} multiline
        disabled={!enabled || saving || (uncertain ? !adapter.getQueueReceipt : !draft.trim() || !!command)} onPress={() => { void submit(); }} />
      {uncertain && writer ? <Button testID="native-queue-new" label={draft ? t('Draft message') : t('New message')} variant="text" disabled={saving}
        onPress={() => { if (currentSheet() && entry.read() === state && !saving) setWritingNext(true); }} /> : null}
    </Sheet>
  </View>;
}

function QueueDraft({ text, canRead }: { text: string; canRead: () => boolean }) {
  const { t } = useTranslation(['chat', 'common']);
  const [sheet, setSheet] = useState<object | null>(null);
  const current = useRef<object | null>(null);
  const [copy, setCopy] = useState<'ready' | 'copying' | 'copied' | 'failed'>('ready');
  useLayoutEffect(() => () => { current.current = null; }, []);
  const close = () => { current.current = null; setSheet(null); };
  const copyText = async () => {
    if (!sheet || current.current !== sheet || copy === 'copying') return;
    if (!canRead()) return close();
    setCopy('copying');
    const copied = await Clipboard.setStringAsync(text).catch(() => false);
    if (current.current === sheet) setCopy(copied ? 'copied' : 'failed');
  };
  return <>
    <Button label={t('View draft for original chat')} testID="native-queue-draft" variant="text" multiline onPress={() => {
      if (!canRead()) return;
      Keyboard.dismiss();
      current.current = {};
      setCopy('ready');
      setSheet(current.current);
    }} />
    <DraftPreviewSheet visible={!!sheet} text={text} title={t('Draft')} testID="native-queue-preview"
      onClose={close} action={<Button testID="native-queue-copy" loading={copy === 'copying'} multiline
        label={copy === 'copied' ? t('Copied') : copy === 'failed' ? t('Copy failed') : t('Copy', { ns: 'common' })}
        onPress={() => { void copyText(); }} />} />
  </>;
}

const styles = StyleSheet.create({
  body: { padding: Space.lg, gap: Space.sm },
  resolved: { paddingHorizontal: Space.lg, gap: Space.sm },
  sheet: { paddingHorizontal: Space.lg, gap: Space.lg },
  caption: { fontSize: FontSize.secondary, lineHeight: LineHeight.secondary, textAlign: 'center' },
  input: { maxHeight: LineHeight.secondary * 7 },
});
