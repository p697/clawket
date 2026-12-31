import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withDelay, withTiming } from 'react-native-reanimated';
import { BottomSheetScrollView } from '@gorhom/bottom-sheet';
import { useTranslation } from 'react-i18next';
import type { AgentAdapter, AgentDescriptor, CronJob, CronRunLogEntry, HeartbeatSettings } from '@clawket/agent-protocol';
import { ChevronRight } from '../../components/ui/DirectionalIcon';
import { Banner } from '../../components/ui/Banner';
import { Button } from '../../components/ui/Button';
import { FormTextInput } from '../../components/ui/FormTextInput';
import { SegmentedTabs } from '../../components/ui/SegmentedTabs';
import { SettingsGroup, SettingsRow } from '../../components/ui/SettingsGroup';
import { Sheet } from '../../components/ui/Sheet';
import { ListSkeleton } from '../../components/ui/ListSkeleton';
import { ThemedSwitch } from '../../components/ui/ThemedSwitch';
import { useAppTheme } from '../../theme';
import { describeScheduleHuman } from '../../utils/cron';
import { ControlSize, FontSize, FontWeight, IconSize, LineHeight, Motion, Radius, Space } from '../../theme/tokens';
import { CronFailureAckService } from '../../services/cron-failure-acks';
import { cronFailureRunEntry, failedCronJobs } from './cron-failures';
import { analyticsEvents } from '../../services/analytics/events';
import { cronJobModel, cronModelLabel, cronRunStatus, filterAgentCronRuns, isSystemOwnedCronJob } from './cron-model';
import { formatCronDate } from './cron-schedule';
import { CronRunSheet } from './CronRunSheet';
import { takeCreatedCronJob, useCronJobs } from './useCronJobs';

// The heartbeat form can outgrow the screen: fixed detents plus the
// Gorhom-integrated scroll view (a plain ScrollView in a dynamic-height sheet
// hands its drags to the sheet, which snaps back instead of scrolling).
const HEARTBEAT_SNAP_POINTS: string[] = ['82%', '92%'];
// The first page of run records each live adapter last answered, per Agent: returning to the Runs tab
// starts from it and refreshes in place instead of flashing placeholders over an empty list first
// (owner rule 2026-09-29: a wait never moves the layout).
type RunsPage = Readonly<{ runs: ReadonlyArray<CronRunLogEntry>; nextOffset: number | null }>;
const runsCache = new WeakMap<AgentAdapter, Map<string, RunsPage>>();

export type CronSectionProps = Readonly<{
  adapter: AgentAdapter;
  agent: AgentDescriptor;
  online: boolean;
  refreshKey?: number;
  onCreate: () => void;
  onEdit: (jobId: string) => void;
  /** Opens the session that still holds a run's transcript (from the execution record). */
  onOpenSession?: (sessionKey: string) => void;
}>;

export function CronSection(props: CronSectionProps): React.JSX.Element {
  const identity = useRef({ adapter: props.adapter, revision: 0 });
  if (identity.current.adapter !== props.adapter) identity.current = { adapter: props.adapter, revision: identity.current.revision + 1 };
  return <CronSectionContent key={`${identity.current.revision}:${props.agent.connectionId}:${props.agent.agentId}`} {...props} />;
}

function CronSectionContent({ adapter, agent, online, refreshKey, onCreate, onEdit, onOpenSession }: CronSectionProps): React.JSX.Element {
  const { t, i18n } = useTranslation(['common', 'settings', 'config']);
  const { theme } = useAppTheme();
  const styles = useMemo(() => createStyles(theme.colors), [theme.colors]);
  const operations = adapter.management?.cron;
  const { jobs, loading, error: loadError, reload, accept, invalidate, isCurrent, lead } = useCronJobs(adapter, agent, online, refreshKey);
  // The page lands on the run records (owner decision 2026-09-19): what a scheduled task did
  // matters more often than how it is configured. Only an Agent with no jobs yet opens on the job
  // list, where the empty state offers creation. The landing tab is settled once the job list is
  // first known, so a later create or delete never flips a tab the user is looking at.
  const [chosenView, setView] = useState<'jobs' | 'runs' | null>(null);
  const landingView = useRef<'jobs' | 'runs' | null>(null);
  if (landingView.current === null && jobs) landingView.current = jobs.length && operations?.runs ? 'runs' : 'jobs';
  const view = chosenView ?? landingView.current ?? 'jobs';
  // Returning from the editor with a new task shows it: job definitions, the new row first and
  // briefly marked, instead of the run records the page otherwise lands on (owner decision 2026-09-27).
  const [freshJobId, setFreshJobId] = useState<string | null>(null);
  useEffect(() => {
    const created = takeCreatedCronJob({ connectionId: agent.connectionId, agentId: agent.agentId });
    if (!created) return;
    setView('jobs');
    lead(created);
    setFreshJobId(created);
    AccessibilityInfo.announceForAccessibility(t('Scheduled task created', { ns: 'settings' }));
    const timer = setTimeout(() => setFreshJobId(null), FRESH_JOB_MARK_MS);
    return () => { clearTimeout(timer); setFreshJobId(null); };
    // `t` and `lead` are stable for this list; only a focus (refreshKey) delivers a new task.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agent.agentId, agent.connectionId, refreshKey]);
  const runsKey = `${agent.connectionId}:${agent.agentId}`;
  const [runs, setRuns] = useState<ReadonlyArray<CronRunLogEntry>>(() => runsCache.get(adapter)?.get(runsKey)?.runs ?? []);
  const [nextOffset, setNextOffset] = useState<number | null>(() => runsCache.get(adapter)?.get(runsKey)?.nextOffset ?? null);
  // Placeholders stand in only until the history first answers; later reads refresh it in place.
  const [runsAnswered, setRunsAnswered] = useState(() => runsCache.get(adapter)?.has(runsKey) === true);
  const [runsLoading, setRunsLoading] = useState(false);
  const [heartbeat, setHeartbeat] = useState<HeartbeatSettings | null>(null);
  const [heartbeatVisible, setHeartbeatVisible] = useState(false);
  const [selectedRun, setSelectedRun] = useState<CronRunLogEntry | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const busyRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [heldMessage, setHeldMessage] = useState<string | null>(null);
  const runRequest = useRef(0);
  const canCreate = adapter.capabilities.cronCreate && Boolean(operations?.add);
  const canShowHeartbeat = adapter.capabilities.heartbeat && Boolean(operations?.heartbeat?.get);
  const loadRuns = useCallback(async (offset = 0) => {
    if (!online || !operations?.runs || !isCurrent()) return;
    const request = ++runRequest.current;
    setRunsLoading(true);
    try {
      const page = await operations.runs({ scope: 'all', limit: 100, offset, sortDir: 'desc' });
      if (!isCurrent() || request !== runRequest.current) return;
      setRuns(current => offset ? [...current, ...page.entries] : page.entries);
      setNextOffset(page.hasMore ? page.nextOffset : null);
      if (!offset) {
        let pages = runsCache.get(adapter);
        if (!pages) { pages = new Map(); runsCache.set(adapter, pages); }
        pages.set(runsKey, { runs: page.entries, nextOffset: page.hasMore ? page.nextOffset : null });
      }
      setRunsAnswered(true);
      setError(null);
    } catch (reason) {
      if (isCurrent() && request === runRequest.current) setError(errorMessage(reason, t('Failed to load scheduled tasks', { ns: 'settings' })));
    } finally {
      if (isCurrent() && request === runRequest.current) setRunsLoading(false);
    }
  }, [adapter, isCurrent, online, operations, runsKey, t]);
  useEffect(() => { if (view === 'runs') void loadRuns(); }, [loadRuns, refreshKey, view]);
  // Seeing the run records is what clears the profile's red failure count: the failures head this
  // tab, so every current one is marked as seen once the job list behind them is known.
  useEffect(() => {
    if (view !== 'runs' || !jobs) return;
    void CronFailureAckService.acknowledge(agent.connectionId, agent.agentId, jobs).catch(() => {
      // Acknowledgement is a local convenience; the badge simply stays until the next visit.
    });
  }, [agent.agentId, agent.connectionId, jobs, view]);
  useEffect(() => {
    if (!online || !canShowHeartbeat) return;
    let active = true;
    void operations?.heartbeat?.get().then(value => {
      if (active && isCurrent()) setHeartbeat(value);
    }).catch(reason => {
      if (active && isCurrent()) setError(errorMessage(reason, t('Failed to load scheduled tasks', { ns: 'settings' })));
    });
    return () => { active = false; };
  }, [canShowHeartbeat, isCurrent, online, operations, refreshKey, t]);
  const toggle = async (job: CronJob) => {
    if (!online || busyRef.current || !operations?.update || isSystemOwnedCronJob(job)) return;
    busyRef.current = true;
    invalidate();
    setBusy(job.id);
    setError(null);
    try {
      const updated = await operations.update(job.id, { enabled: !job.enabled });
      analyticsEvents.cronEnabledChanged({ enabled: !job.enabled, source: 'task_list' });
      if (!isCurrent()) return;
      accept(updated);
      await reload();
    } catch (reason) {
      if (isCurrent()) setError(errorMessage(reason, t('Failed to save scheduled task', { ns: 'settings' })));
    } finally {
      if (isCurrent()) { busyRef.current = false; setBusy(null); }
    }
  };
  const saveHeartbeat = async (settings: HeartbeatSettings) => {
    if (!online || busyRef.current || !canShowHeartbeat || !operations?.heartbeat?.set) return;
    busyRef.current = true;
    setBusy('heartbeat');
    try {
      await operations.heartbeat.set(settings);
      if (!isCurrent()) return;
      setHeartbeat(settings);
      setHeartbeatVisible(false);
    } catch (reason) {
      if (isCurrent()) setError(errorMessage(reason, t('Failed to save scheduled task', { ns: 'settings' })));
    } finally {
      if (isCurrent()) { busyRef.current = false; setBusy(null); }
    }
  };
  const message = error ?? (loadError ? errorMessage(loadError, t('Failed to load scheduled tasks', { ns: 'settings' })) : null);
  const shownMessage = message ?? heldMessage;
  const failedJobs = failedCronJobs(jobs ?? []);
  const failedRuns = failedJobs.map(cronFailureRunEntry);
  // The failed runs sit first, rebuilt from job state; drop their history twins so the same run
  // does not appear twice once the page that contains it has loaded.
  const visibleRuns = filterAgentCronRuns(runs, jobs ?? []).filter((run) => !failedRuns.some((failed) => (
    failed.jobId === run.jobId && (failed.runAtMs ?? failed.ts) === (run.runAtMs ?? run.ts)
  )));
  if (jobs === null && !shownMessage && online) return <CronLoading />;
  return <>
    <View testID="agent-cron-section" style={styles.root}>
      {operations?.runs ? <SegmentedTabs testID="agent-cron-tabs" tabs={[
        { key: 'jobs', label: t('Jobs', { ns: 'settings' }) }, { key: 'runs', label: t('Runs', { ns: 'settings' }) },
      ]} active={view} onSwitch={setView} /> : null}
      {shownMessage ? <Banner testID="agent-cron-error" tone="bad" message={shownMessage} actionLabel={t('Retry')}
        onAction={() => {
          // The notice holds its place until the retry answers, instead of vanishing and returning.
          setHeldMessage(shownMessage);
          setError(null);
          void Promise.all([reload(), view === 'runs' ? loadRuns() : undefined]).finally(() => setHeldMessage(null));
        }} /> : null}
      {view === 'jobs' ? <View style={styles.groups}>
        <View style={styles.jobList}>
          <View style={styles.summaryRow}>
            <Text style={[styles.fieldLabel, styles.actionButton]}>{t('{{total}} tasks · {{enabled}} enabled', { ns: 'settings', total: jobs?.length ?? 0, enabled: jobs?.filter(job => job.enabled).length ?? 0 })}</Text>
            <Button label={t('Refresh')} variant="ghost" size="sm" disabled={!online || loading || Boolean(busy)} onPress={() => { void reload(); }} />
          </View>
          <View testID="agent-cron-job-list">{jobs?.map(job => <View key={job.id} style={rowStyles.row}>
            {freshJobId === job.id ? <FreshJobMark testID={`agent-cron-job-${job.id}-new`} color={theme.colors.surface} /> : null}
            <Pressable testID={`agent-cron-job-${job.id}`} accessibilityRole="button" accessibilityLabel={job.name}
              style={rowStyles.content} onPress={() => onEdit(job.id)}>
              <View style={rowStyles.titleRow}><Text style={[styles.runText, rowStyles.title]}>{job.name}</Text><ChevronRight size={IconSize.sm} color={theme.colors.inkTertiary} /></View>
              <Text style={styles.fieldLabel}>{describeScheduleHuman(job.schedule, t)}</Text>
              {isSystemOwnedCronJob(job) ? <Text style={styles.fieldLabel}>{t('Managed by OpenClaw', { ns: 'settings' })}</Text> : null}
              {adapter.capabilities.cronModel && cronJobModel(job) ? <Text testID={`agent-cron-job-model-${job.id}`} style={styles.fieldLabel}>
                {`${t('Model', { ns: 'settings' })} · ${cronModelLabel(cronJobModel(job)!, [])}`}</Text> : null}
              <Text style={styles.fieldLabel}>{job.enabled
                ? `${t('Next run', { ns: 'settings' })} · ${formatCronDate(job.state.nextRunAtMs, i18n?.resolvedLanguage)}`
                : t('Paused', { ns: 'settings' })}</Text>
              {job.state.runningAtMs ? <Text style={styles.fieldLabel}>{t('Running', { ns: 'settings' })}</Text>
                : (job.state.lastRunStatus ?? job.state.lastStatus) === 'error' ? <Text numberOfLines={2} style={[styles.fieldLabel, { color: theme.colors.bad }]}>
                  {t('Failed', { ns: 'settings' })}{job.state.lastError ? ` · ${job.state.lastError}` : ''}
                </Text> : null}
            </Pressable>
            {operations?.update && !isSystemOwnedCronJob(job) ? <View style={rowStyles.switchTarget}><ThemedSwitch testID={`agent-cron-switch-${job.id}`}
              value={job.enabled} disabled={!online || Boolean(busy)} accessibilityLabel={`${t('Enable', { ns: 'settings' })}: ${job.name}`}
              accessibilityState={{ disabled: !online || Boolean(busy), busy: busy === job.id }} onValueChange={() => { void toggle(job); }} /></View> : null}
          </View>)}</View>
        </View>
        {jobs?.length === 0 ? <View><Text testID="agent-cron-empty" style={styles.emptyText}>{t('No cron jobs configured', { ns: 'settings' })}</Text>
          {canCreate ? <Button testID="agent-cron-create" label={t('New cron job', { ns: 'config' })} disabled={!online} onPress={onCreate} /> : null}</View> : null}
        {canShowHeartbeat ? <SettingsRow testID="agent-cron-heartbeat" title={t('Heartbeat', { ns: 'settings' })} value={heartbeat?.every} showChevron onPress={() => setHeartbeatVisible(true)} /> : null}
      </View> : <View>
        {failedRuns.length ? <View testID="agent-cron-failed" style={styles.failedGroup}>
          <Text testID="agent-cron-failed-count" style={[styles.fieldLabel, { color: theme.colors.bad }]}>{t('{{count}} failed', { ns: 'settings', count: failedRuns.length })}</Text>
          {failedRuns.map((run) => <SettingsRow key={`failed:${run.jobId}`} testID={`agent-cron-failed-${run.jobId}`}
            title={run.jobName ?? run.jobId} subtitle={formatCronDate(run.runAtMs ?? run.ts, i18n?.resolvedLanguage)} value={t('Failed', { ns: 'settings' })}
            attention showChevron onPress={() => setSelectedRun(run)} />)}
        </View> : null}
        {runsLoading && !runsAnswered && !runs.length ? <CronLoading /> : null}
        {visibleRuns.map((run, index) => <SettingsRow key={`${run.jobId}:${run.ts}:${index}`} testID={`agent-cron-run-${run.jobId}-${run.ts}`}
          title={run.jobName ?? jobs?.find(job => job.id === run.jobId)?.name ?? run.jobId}
          subtitle={formatCronDate(run.runAtMs ?? run.ts, i18n?.resolvedLanguage)} value={translateCronRunStatus(cronRunStatus(run), t)}
          attention={run.status === 'error'} showChevron onPress={() => setSelectedRun(run)} />)}
        {(runsAnswered || !runsLoading) && !visibleRuns.length && !failedRuns.length ? <Text testID="agent-cron-runs-empty" style={styles.emptyText}>{t('No runs yet', { ns: 'settings' })}</Text> : null}
        {nextOffset !== null ? <Button testID="cron-runs-more" label={t('Load more', { ns: 'settings' })} variant="ghost" loading={runsLoading} disabled={!online}
          onPress={() => { if (!runsLoading) void loadRuns(nextOffset); }} /> : null}
      </View>}
    </View>
    <HeartbeatSheet visible={heartbeatVisible} settings={heartbeat} online={online} saving={busy === 'heartbeat'}
      canSave={canShowHeartbeat && Boolean(operations?.heartbeat?.set)} onClose={() => { if (!busy) setHeartbeatVisible(false); }} onSave={settings => { void saveHeartbeat(settings); }} />
    <CronRunSheet run={selectedRun} loadContent={operations?.runContent} onOpenSession={onOpenSession} onClose={() => setSelectedRun(null)} />
  </>;
}

function translateCronRunStatus(status: ReturnType<typeof cronRunStatus>, t: ReturnType<typeof useTranslation>['t']): string {
  if (status === 'Succeeded') return t('Succeeded', { ns: 'settings' });
  if (status === 'Failed') return t('Failed', { ns: 'settings' });
  if (status === 'Skipped') return t('Skipped', { ns: 'settings' });
  return t('Unknown', { ns: 'common' });
}
/** The new task's mark holds, then fades; the whole cue ends within this. */
const FRESH_JOB_MARK_MS = 2_400;
const FRESH_JOB_HOLD_MS = 1_400;

function FreshJobMark({ color, testID }: Readonly<{ color: string; testID: string }>): React.JSX.Element {
  const reduceMotion = useReducedMotion();
  const opacity = useSharedValue(1);
  useEffect(() => {
    opacity.value = withDelay(FRESH_JOB_HOLD_MS, withTiming(0, { duration: reduceMotion ? 0 : Motion.duration.slow * 2 }));
  }, [opacity, reduceMotion]);
  const fade = useAnimatedStyle(() => ({ opacity: opacity.value }));
  return <Animated.View testID={testID} pointerEvents="none" style={[rowStyles.fresh, { backgroundColor: color }, fade]} />;
}

const rowStyles = StyleSheet.create({
  row: { minHeight: ControlSize.rosterRow, paddingVertical: Space.lg, flexDirection: 'row', gap: Space.md, alignItems: 'flex-start' },
  // Bleeds into the page gutter so the text keeps its column while the row reads as marked.
  fresh: { position: 'absolute', top: Space.xs, bottom: Space.xs, left: -Space.md, right: -Space.md, borderRadius: Radius.card },
  content: { flex: 1, gap: Space.xs },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: Space.sm },
  title: { flexShrink: 1, fontWeight: FontWeight.semibold },
  switchTarget: { minHeight: ControlSize.floatingButton, justifyContent: 'center' },
});

function HeartbeatSheet({
  visible,
  settings,
  online,
  saving,
  canSave,
  onClose,
  onSave,
}: Readonly<{
  visible: boolean;
  settings: HeartbeatSettings | null;
  online: boolean;
  saving: boolean;
  canSave: boolean;
  onClose: () => void;
  onSave: (settings: HeartbeatSettings) => void;
}>): React.JSX.Element {
  const { t } = useTranslation(['common', 'settings']);
  const { theme } = useAppTheme();
  const styles = useMemo(() => createStyles(theme.colors), [theme.colors]);
  const [draft, setDraft] = useState<HeartbeatSettings>(() => heartbeatDraft(settings));
  useEffect(() => setDraft(heartbeatDraft(settings)), [settings, visible]);
  const update = (key: keyof HeartbeatSettings, value: string) => {
    setDraft((current) => ({ ...current, [key]: value }));
  };
  return (
    <Sheet
      testID="agent-cron-heartbeat-editor"
      visible={visible}
      title={t('Heartbeat', { ns: 'settings' })}
      closeAccessibilityLabel={t('Cancel', { ns: 'common' })}
      dismissOnBackdropPress={!saving}
      snapPoints={HEARTBEAT_SNAP_POINTS}
      onClose={onClose}
    >
      <BottomSheetScrollView contentContainerStyle={styles.sheetContent} keyboardShouldPersistTaps="handled">
        <FormField
          testID="agent-heartbeat-every"
          label={t('Every', { ns: 'settings' })}
          value={draft.every}
          onChangeText={(value) => update('every', value)}
        />
        <View style={styles.actionRow}>
          <FormField
            testID="agent-heartbeat-start"
            label={t('Active Start', { ns: 'settings' })}
            value={draft.activeStart}
            onChangeText={(value) => update('activeStart', value)}
            style={styles.actionButton}
          />
          <FormField
            testID="agent-heartbeat-end"
            label={t('Active End', { ns: 'settings' })}
            value={draft.activeEnd}
            onChangeText={(value) => update('activeEnd', value)}
            style={styles.actionButton}
          />
        </View>
        <FormField
          testID="agent-heartbeat-timezone"
          label={t('Timezone', { ns: 'settings' })}
          value={draft.activeTimezone}
          onChangeText={(value) => update('activeTimezone', value)}
        />
        <FormField
          testID="agent-heartbeat-session"
          label={t('Session', { ns: 'settings' })}
          value={draft.session}
          onChangeText={(value) => update('session', value)}
        />
        <FormField
          testID="agent-heartbeat-model"
          label={t('Model', { ns: 'settings' })}
          value={draft.model}
          onChangeText={(value) => update('model', value)}
        />
        {canSave ? (
          <Button
            testID="agent-heartbeat-save"
            label={t('Save', { ns: 'common' })}
            disabled={!online}
            loading={saving}
            onPress={() => onSave(draft)}
          />
        ) : null}
      </BottomSheetScrollView>
    </Sheet>
  );
}

function FormField({
  testID,
  label,
  value,
  onChangeText,
  placeholder,
  multiline = false,
  style,
}: Readonly<{
  testID: string;
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  placeholder?: string;
  multiline?: boolean;
  style?: object;
}>): React.JSX.Element {
  const { theme } = useAppTheme();
  const styles = useMemo(() => createStyles(theme.colors), [theme.colors]);
  return (
    <View style={[styles.field, style]}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <FormTextInput
        testID={testID}
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        multiline={multiline}
        minHeight={multiline ? ControlSize.settingsRow * 3 : undefined}
      />
    </View>
  );
}

function CronLoading(): React.JSX.Element {
  return <ListSkeleton testID="agent-cron-loading" detail trailing="switch" />;
}

function heartbeatDraft(settings: HeartbeatSettings | null): HeartbeatSettings {
  return settings ?? {
    every: '',
    activeStart: '',
    activeEnd: '',
    activeTimezone: '',
    session: '',
    model: '',
  };
}


function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  if (typeof error === 'string' && error.trim()) return error;
  return fallback;
}

function createStyles(colors: ReturnType<typeof useAppTheme>['theme']['colors']) {
  return StyleSheet.create({
    root: { gap: Space.lg },
    groups: { gap: Space.xl },
    // The summary line and the first job read as one list: the job rows carry
    // their own vertical padding, so only a small gap keeps the count from
    // floating away from the tasks it describes.
    jobList: { gap: Space.sm },
    summaryRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Space.md,
    },
    failedGroup: { gap: Space.xs, marginBottom: Space.lg },
    emptyText: {
      paddingVertical: Space.xxl,
      color: colors.inkSecondary,
      fontSize: FontSize.secondary,
      lineHeight: LineHeight.secondary,
      fontWeight: FontWeight.regular,
      textAlign: 'center',
    },
    sheetContent: {
      paddingHorizontal: Space.xl,
      paddingBottom: Space.xxl,
      gap: Space.xl,
    },
    confirmContent: {
      paddingHorizontal: Space.xl,
      paddingBottom: Space.xxl,
      gap: Space.xl,
    },
    detailText: {
      color: colors.inkSecondary,
      fontSize: FontSize.secondary,
      lineHeight: LineHeight.secondary,
      fontWeight: FontWeight.regular,
      textAlign: 'center',
    },
    runText: {
      color: colors.ink,
      fontSize: FontSize.body,
      lineHeight: LineHeight.body,
      fontWeight: FontWeight.regular,
    },
    actionRow: {
      flexDirection: 'row',
      gap: Space.md,
    },
    actionButton: { flex: 1 },
    field: { gap: Space.sm },
    fieldLabel: {
      color: colors.inkSecondary,
      fontSize: FontSize.secondary,
      lineHeight: LineHeight.secondary,
      fontWeight: FontWeight.regular,
    },
  });
}
