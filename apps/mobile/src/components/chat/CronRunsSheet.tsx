import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Check, CircleAlert, CircleMinus } from 'lucide-react-native';
import { useAppTheme } from '../../theme';
import { IconSize, Space } from '../../theme/tokens';
import { Button } from '../ui/Button';
import { SettingsDivider, SettingsGroup, SettingsRow } from '../ui/SettingsGroup';
import { Sheet } from '../ui/Sheet';

/** One scheduled result as the conversation reads it (a Thread run card). */
export type CronRunRow = Readonly<{
  id: string;
  title: string;
  status: 'streaming' | 'tool_calling' | 'completed' | 'succeeded' | 'failed' | 'skipped';
  statusLabel: string;
  timeLabel: string;
  updatedAt: number;
  jobId?: string;
  canOpenLogs?: boolean;
  runnable?: boolean;
}>;

type RerunState = 'idle' | 'busy' | 'started' | 'failed';

/**
 * What the folded line stands for: each run, opening its own record. The newest
 * failed task keeps its two ways forward, View logs and Run again.
 */
export function CronRunsSheet<T extends CronRunRow>({ runs, visible, onClose, onOpenRun, onOpenLogs, onRerun }: Readonly<{
  /** Newest first. */
  runs: ReadonlyArray<T>;
  visible: boolean;
  onClose: () => void;
  onOpenRun: (run: T) => void;
  onOpenLogs?: (run: T) => void;
  onRerun?: (run: T) => Promise<unknown>;
}>): React.JSX.Element {
  const { t } = useTranslation('chat');
  const { theme: { colors } } = useAppTheme();
  const failed = runs.find(run => run.status === 'failed');
  const [rerun, setRerun] = useState<{ runId: string; state: RerunState } | null>(null);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const rerunState = failed && rerun?.runId === failed.id ? rerun.state : 'idle';
  // Another sheet or page opens only once this one has left the screen.
  const next = useRef<(() => void) | null>(null);
  const leaveFor = (action: () => void) => { next.current = action; onClose(); };
  return (
    <Sheet visible={visible} title={t('Scheduled tasks')} onClose={onClose} tone="grouped" testID="thread-cron-runs"
      closeAccessibilityLabel={t('Close', { ns: 'common' })} contentStyle={styles.body}
      onAfterClose={() => { const action = next.current; next.current = null; action?.(); }}>
      <SettingsGroup density="comfortable">
        {runs.map((run, index) => {
          const bad = run.status === 'failed';
          const Icon = bad ? CircleAlert : run.status === 'skipped' ? CircleMinus : Check;
          return <React.Fragment key={run.id}>
            {index > 0 ? <SettingsDivider /> : null}
            <SettingsRow testID={`thread-cron-run-${run.id}`} title={run.title}
              subtitle={`${run.statusLabel} · ${run.timeLabel}`}
              leading={<Icon size={IconSize.md} strokeWidth={1.75} color={bad ? colors.bad : colors.inkTertiary} />}
              accessibilityLabel={[run.title, run.statusLabel, run.timeLabel].filter(Boolean).join(', ')}
              showChevron onPress={() => leaveFor(() => onOpenRun(run))} />
          </React.Fragment>;
        })}
      </SettingsGroup>
      {failed && ((failed.canOpenLogs && onOpenLogs) || (failed.jobId && failed.runnable && onRerun)) ? (
        <View style={styles.actions}>
          {failed.jobId && failed.runnable && onRerun ? (
            <Button testID="thread-cron-rerun" multiline variant="primary" size="lg" loading={rerunState === 'busy'}
              disabled={rerunState === 'started'}
              label={rerunState === 'started' ? t('Run started') : rerunState === 'failed' ? t('Could not start the run') : runs.length > 1 ? `${t('Run again')} · ${failed.title}` : t('Run again')}
              onPress={() => {
                setRerun({ runId: failed.id, state: 'busy' });
                onRerun(failed).then(
                  () => { if (live.current) setRerun({ runId: failed.id, state: 'started' }); },
                  () => { if (live.current) setRerun({ runId: failed.id, state: 'failed' }); },
                );
              }} />
          ) : null}
          {failed.canOpenLogs && onOpenLogs ? (
            <Button testID="thread-cron-logs" multiline variant="text" label={t('View logs')}
              onPress={() => leaveFor(() => onOpenLogs(failed))} />
          ) : null}
        </View>
      ) : null}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: Space.lg, gap: Space.lg },
  actions: { gap: Space.xs },
});
