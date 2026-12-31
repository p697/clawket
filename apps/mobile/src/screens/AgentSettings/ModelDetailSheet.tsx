import React, { useEffect, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { useTranslation } from 'react-i18next';
import type { ModelDeletionPreview } from '@clawket/agent-protocol';
import { Banner } from '../../components/ui/Banner';
import {
  SettingsDivider,
  SettingsGroup,
  SettingsRow,
} from '../../components/ui/SettingsGroup';
import { Sheet } from '../../components/ui/Sheet';
import { Space } from '../../theme/tokens';
import {
  formatContextWindow,
  formatCostNumber,
  type AgentModelRow,
  type ModelsMode,
} from './models-model';

export type ModelDetailSheetProps = Readonly<{
  visible: boolean;
  row: AgentModelRow | null;
  mode: ModelsMode;
  online: boolean;
  dirty: boolean;
  busy: boolean;
  deletion: ModelDeletionPreview | null;
  error: string | null;
  canDelete: boolean;
  canSelectCurrent?: boolean;
  onClose: () => void;
  onSetDefault: (row: AgentModelRow) => void;
  onToggleFallback: (row: AgentModelRow) => void;
  onDelete: (row: AgentModelRow) => void;
}>;

type Translate = (key: string, options: { ns: string; targets?: string }) => string;

function blockLabel(reason: string, t: Translate): string {
  if (reason === 'model_not_configured') return t('Not in Gateway config', { ns: 'settings' });
  if (reason.startsWith('defaults_')) return t('Agent defaults', { ns: 'settings' });
  if (reason.startsWith('agent_')) return t('An Agent', { ns: 'settings' });
  if (reason === 'channel_model_override') return t('A channel', { ns: 'settings' });
  return t('A hook', { ns: 'settings' });
}

/**
 * Why the delete row is disabled: the references still using the model, or
 * the plain fact that Gateway config never held it (a catalog-only row).
 */
export function describeDeletionBlock(preview: ModelDeletionPreview | null, t: Translate): string | undefined {
  if (!preview || preview.canDelete) return undefined;
  const reasons = preview.blocks.map((block) => block.reason);
  const targets = [...new Set(reasons.filter((reason) => reason !== 'model_not_configured').map((reason) => blockLabel(reason, t)))];
  if (targets.length > 0) return t('Still used by {{targets}}', { ns: 'settings', targets: targets.join(', ') });
  return reasons.length > 0 ? t('Not in Gateway config', { ns: 'settings' }) : undefined;
}

/** Everything about one catalog model plus the actions the backend allows on it. */
export function ModelDetailSheet({
  visible,
  row,
  mode,
  online,
  dirty,
  busy,
  deletion,
  error,
  canDelete,
  canSelectCurrent = true,
  onClose,
  onSetDefault,
  onToggleFallback,
  onDelete,
}: ModelDetailSheetProps): React.JSX.Element {
  const { t } = useTranslation(['common', 'settings', 'config', 'chat']);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setCopied(false);
  }, [row?.key, visible]);

  const manage = mode === 'manage';
  const deletionBlock = describeDeletionBlock(deletion, t);
  const contextWindow = formatContextWindow(row?.model.contextWindow);
  const capabilities = [
    row?.model.reasoning ? t('Reasoning', { ns: 'chat' }) : null,
    row?.model.input?.includes('image') ? t('Image', { ns: 'settings' }) : null,
  ].filter(Boolean).join(' · ');
  const cost = row?.model.cost;
  const writeLocked = !online || busy;
  const immediateLocked = writeLocked || dirty;
  const immediateHint = dirty ? t('Save changes first', { ns: 'settings' }) : undefined;

  const copyReference = () => {
    if (!row) return;
    void Clipboard.setStringAsync(row.reference).then(() => setCopied(true)).catch(() => setCopied(false));
  };

  return (
    <Sheet
      testID="agent-model-detail"
      visible={visible}
      title={row?.name ?? ''}
      closeAccessibilityLabel={t('Close', { ns: 'common' })}
      dismissOnBackdropPress={!busy}
      onClose={() => { if (!busy) onClose(); }}
      keyboardBehavior="interactive"
      keyboardBlurBehavior="restore"
    >
      {row ? (
        <View style={styles.content}>
          {error ? <Banner testID="agent-model-detail-error" tone="bad" message={error} /> : null}
          <SettingsGroup>
            <SettingsRow title={t('Model ID', { ns: 'settings' })} value={row.id} />
            <SettingsDivider inset="content" />
            <SettingsRow title={t('Provider', { ns: 'settings' })} value={row.provider || t('Other', { ns: 'settings' })} />
            {contextWindow ? (
              <>
                <SettingsDivider inset="content" />
                <SettingsRow title={t('Context window', { ns: 'settings' })} value={contextWindow} />
              </>
            ) : null}
            {capabilities ? (
              <>
                <SettingsDivider inset="content" />
                <SettingsRow title={t('Capabilities', { ns: 'settings' })} value={capabilities} />
              </>
            ) : null}
            {cost ? (
              <>
                <SettingsDivider inset="content" />
                <SettingsRow
                  title={t('Cost per 1M tokens', { ns: 'settings' })}
                  value={`$${formatCostNumber(cost.input)} / $${formatCostNumber(cost.output)}`}
                />
              </>
            ) : null}
          </SettingsGroup>

          <SettingsGroup>
            {manage || canSelectCurrent ? <SettingsRow
              testID="agent-model-set-default"
              title={manage
                ? t('Set as default model', { ns: 'settings' })
                : t('Set as current model', { ns: 'settings' })}
              value={row.current ? t('Current', { ns: 'config' }) : busy && !manage ? t('Loading...', { ns: 'common' }) : undefined}
              disabled={row.current || (manage ? !online : writeLocked)}
              onPress={() => onSetDefault(row)}
            /> : null}
            {manage ? (
              <>
                <SettingsDivider inset="content" />
                <SettingsRow
                  testID="agent-model-toggle-fallback"
                  title={row.fallbackIndex >= 0
                    ? t('Remove from fallbacks', { ns: 'settings' })
                    : t('Add to fallbacks', { ns: 'settings' })}
                  disabled={row.current || !online}
                  onPress={() => onToggleFallback(row)}
                />
              </>
            ) : null}
            <SettingsDivider inset="content" />
            <SettingsRow
              testID="agent-model-copy"
              title={t('Copy model reference', { ns: 'settings' })}
              value={copied ? t('Copied', { ns: 'config' }) : row.reference}
              onPress={copyReference}
            />
            {manage && canDelete ? (
              <>
                <SettingsDivider inset="content" />
                <SettingsRow
                  testID="agent-model-delete"
                  title={t('Delete model', { ns: 'settings' })}
                  value={deletionBlock ?? immediateHint}
                  destructive
                  disabled={immediateLocked || deletion === null || !deletion.canDelete}
                  onPress={() => onDelete(row)}
                />
              </>
            ) : null}
          </SettingsGroup>
        </View>
      ) : null}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  content: { gap: Space.lg, paddingHorizontal: Space.lg, paddingBottom: Space.xxl },
});
