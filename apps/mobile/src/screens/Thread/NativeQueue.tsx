import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import type { AgentAdapter, QueueReceipt } from '@clawket/agent-protocol';
import { getConnectionRuntime } from '../../connection';
import { generateId } from '../../services/gateway-auth';
import { Banner } from '../../components/ui/Banner';
import { Button } from '../../components/ui/Button';
import { Sheet } from '../../components/ui/Sheet';
import { FormTextInput } from '../../components/ui/FormTextInput';
import { useAppTheme } from '../../theme';
import { FontSize, LineHeight, Space } from '../../theme/tokens';
import { nativeQueueAdapter, rememberQueue, retireQueue, unconfirmedQueue, type QueueTarget } from './native-queue';

type Props = Readonly<{
  adapter: AgentAdapter | null;
  receiptAdapter?: AgentAdapter | null;
  onQueued: (sessionKey: string) => void;
  target: QueueTarget;
  bottomInset: number;
  enabled: boolean;
  children: React.ReactNode;
}>;

/** The normal composer stays read-only. Only this explicit, text-only action uses the desktop queue. */
export function NativeQueue({ adapter: writer, receiptAdapter = writer, onQueued, target, bottomInset, enabled, children }: Props): React.JSX.Element {
  const { t } = useTranslation(['chat', 'common']);
  const { theme } = useAppTheme();
  const [visible, setVisible] = useState(false);
  const [alternatives, setAlternatives] = useState(false);
  const [pending] = useState(() => unconfirmedQueue(receiptAdapter, target));
  const [draft, setDraft] = useState(pending?.text ?? '');
  const [saving, setSaving] = useState(false);
  const [receipt, setReceipt] = useState<QueueReceipt | null>(pending ? { status: 'unknown' } : null);
  const uncertainKey = useRef<string | null>(pending?.id ?? null);
  const inFlight = useRef(false);
  const current = useRef(true);
  useEffect(() => {
    current.current = true;
    return () => { current.current = false; };
  }, []);
  const uncertain = receipt?.status === 'unknown';
  const queued = receipt?.status === 'queued';
  const adapter = uncertain ? receiptAdapter : writer;
  useEffect(() => { if (!enabled || !adapter) setVisible(false); }, [enabled, adapter]);
  const action = uncertain ? t('Check receipt') : t('Queue in original chat');
  const note = uncertain ? t('Delivery unconfirmed. Check the original chat before sending again.')
    : receipt?.status === 'rejected' ? t('Could not queue this message. Check the original chat.')
      : queued ? t('Added to the queue on your computer.')
        : t('Keep the desktop app open. Your message goes to this same conversation.');
  const submit = async () => {
    if (!adapter || !visible || !enabled || inFlight.current || !current.current || (!uncertain && !draft.trim())) return;
    if (nativeQueueAdapter(getConnectionRuntime().getSnapshot(), target, uncertain ? 'receipt' : 'write') !== adapter) return;
    const existing = unconfirmedQueue(adapter, target);
    if (!uncertain && existing) {
      setDraft(existing.text);
      uncertainKey.current = existing.id;
      setReceipt({ status: 'unknown' });
      return;
    }
    inFlight.current = true;
    setSaving(true);
    let next: QueueReceipt = { status: 'unknown' };
    try {
      if (uncertain) {
        // A timeout never changes the primary action into another write.
        if (uncertainKey.current && adapter.getQueueReceipt) {
          next = await adapter.getQueueReceipt(target.sessionKey, uncertainKey.current);
        }
      } else if (adapter.queuePrompt) {
        const key = generateId();
        uncertainKey.current = key;
        rememberQueue(adapter, target, { id: key, text: draft });
        next = await adapter.queuePrompt(target.sessionKey, draft, key);
      }
    } catch {
      if (!uncertainKey.current) next = { status: 'rejected', reason: 'unavailable' };
    }
    if (next.status !== 'unknown') retireQueue(adapter, target, uncertainKey.current);
    if (!current.current) return;
    inFlight.current = false;
    setSaving(false);
    if (next.status !== 'unknown') uncertainKey.current = null;
    setReceipt(next);
    if (next.status === 'queued') {
      onQueued(target.sessionKey);
      setDraft('');
      setVisible(false);
    }
  };
  // The desktop may release this conversation while a receipt read is in flight. Still
  // acknowledge the result beside the restored composer, without offering another write.
  if (!adapter) return <>
    {receiptAdapter && receipt && !uncertain ? <View style={styles.resolved}>
      <Banner message={note} tone={queued ? 'neutral' : 'bad'} actionLabel={t('Close', { ns: 'common' })}
        onAction={() => setReceipt(null)} />
      {!queued && draft ? <Text selectable numberOfLines={3} style={[styles.caption, { color: theme.colors.ink }]}>{draft}</Text> : null}
    </View> : null}
    {children}
  </>;
  if (alternatives) return <>
    <Button label={t('Back', { ns: 'common' })} disabled={!enabled} variant="text" onPress={() => setAlternatives(false)} />
    {children}
  </>;
  const caption = <Text accessibilityLiveRegion="polite" style={[styles.caption, { color: theme.colors.inkSecondary }]}>{note}</Text>;
  return <View style={[styles.body, { paddingBottom: Math.max(bottomInset, Space.lg) }]}>
    {caption}
    <Button testID="native-queue-open" label={action} disabled={!enabled || saving} multiline
      onPress={() => { if (!inFlight.current) { if (queued) setReceipt(null); setVisible(true); } }} />
    {children ? <Button testID="native-queue-alternatives" label={t('Other options')} variant="text" disabled={!enabled || saving}
      onPress={() => setAlternatives(true)} /> : null}
    <Sheet visible={visible && enabled} title={action} closeAccessibilityLabel={t('Close', { ns: 'common' })}
      testID="native-queue-sheet" contentStyle={styles.sheet} androidKeyboardInputMode="adjustPan"
      dismissOnBackdropPress={!saving} onClose={() => { if (!inFlight.current) setVisible(false); }}>
      {caption}
      <FormTextInput testID="native-queue-message" bottomSheet multiline value={draft}
        editable={!saving && !uncertain} maxLength={128000} inputStyle={styles.input}
        placeholder={t('Message...')} accessibilityLabel={t('Message')}
        onChangeText={value => { if (!inFlight.current && !uncertainKey.current) { setDraft(value); setReceipt(null); } }} />
      <Button testID="native-queue-submit" label={action} loading={saving} multiline
        disabled={!enabled || saving || (uncertain ? !adapter.getQueueReceipt : !draft.trim())} onPress={() => { void submit(); }} />
      {uncertain && writer ? <Button testID="native-queue-new" label={t('New message')} variant="text" disabled={saving}
        onPress={() => { if (!inFlight.current) { retireQueue(adapter, target, uncertainKey.current); uncertainKey.current = null; setDraft(''); setReceipt(null); } }} /> : null}
    </Sheet>
  </View>;
}

const styles = StyleSheet.create({
  body: { padding: Space.lg, gap: Space.sm },
  resolved: { paddingHorizontal: Space.lg, gap: Space.sm },
  sheet: { paddingHorizontal: Space.lg, gap: Space.lg },
  caption: { fontSize: FontSize.secondary, lineHeight: LineHeight.secondary, textAlign: 'center' },
  input: { maxHeight: LineHeight.secondary * 7 },
});
