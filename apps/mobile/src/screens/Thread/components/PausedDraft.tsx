import React, { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { composerDraftStorage } from '../../../services/composer-drafts';
import { useAppTheme } from '../../../theme';
import { FontSize, Space } from '../../../theme/tokens';

export type PausedConversation = { connectionId: string; agentId: string; sessionKey: string };

/** The conversation is paused. This preview cannot enqueue, recover a legacy draft or write storage. */
export function PausedDraft({ conversation, bottomInset }: { conversation: PausedConversation; bottomInset: number }) {
  const { theme } = useAppTheme();
  const { t } = useTranslation('chat');
  const { agentId, connectionId, sessionKey } = conversation;
  const [draft, setDraft] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    void composerDraftStorage.getComposerDraft(agentId, sessionKey, connectionId).then(text => {
      if (current) setDraft(text);
    }, () => undefined);
    return () => { current = false; };
  }, [agentId, sessionKey, connectionId]);
  if (!draft) return null;
  return (
    <View testID="paused-draft" style={[styles.preview, {
      paddingBottom: Math.max(bottomInset, Space.lg), backgroundColor: theme.colors.canvas,
    }]}>
      <Text style={{ fontSize: FontSize.caption, color: theme.colors.inkSecondary }}>{t('Draft')}</Text>
      <ScrollView style={styles.scroll}>
        <Text selectable style={{ fontSize: FontSize.body, color: theme.colors.ink }}>{draft}</Text>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  preview: { paddingHorizontal: Space.lg, paddingTop: Space.md, gap: Space.xs },
  scroll: { maxHeight: 140 },
});
