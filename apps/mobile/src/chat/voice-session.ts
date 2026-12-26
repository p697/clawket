import { Alert, AppState, Linking, Platform } from 'react-native';
import { getRecordingPermissionsAsync, requestRecordingPermissionsAsync } from 'expo-audio';
import { analyticsEvents } from '../services/analytics/events';
import { triggerLightImpact } from '../services/haptics';
import { speechServiceUrl, type SpeechConnection } from '../services/speech/speechStream';
import { createRecording, savedRecordings, RECORDING_SECONDS, PCM_BYTES_PER_SECOND, type SpeechRecording } from '../services/speech/speechRecordings';
import { transcribeRecording } from '../services/speech/transcribeRecording';
import { SpeechError, speechError, speechErrorCopy } from '../services/speech/speechErrors';
import { speechCaptureLease } from '../services/speech/speechCaptureLease';
import { SpeechPcm } from '../services/speech/speechPcm';
import { createSpeechLevelState, processSpeechLevel } from '../services/speech/speechLevel';
import { voiceCapture, voiceCaptureAvailable, type VoiceCaptureTiming } from '../services/speech/voiceCapture';


export type VoicePhase = 'idle' | 'listening' | 'transcribing';
export type VoiceClient = {
  scope?: string;
  enabled?: boolean;
  input?: string;
  t: (key: string, options?: Record<string, unknown>) => string;
  blur?: () => void;
  transcript: (draft: string, text: string, send: boolean) => boolean | void;
  level: (value: number) => void;
  phase: (phase: VoicePhase) => void;
  recovery: (count: number) => void;
  saved: (on: boolean) => void;
  warm?: (on: boolean) => void;
};

type Attempt = {
  scope: string; draft: string; pcm: SpeechPcm; recording?: SpeechRecording; captureId: string;
  cancelled: boolean; stopped: boolean; send: boolean; captured: boolean;
  releaseCapture?: () => void;
  nativeStart?: Promise<unknown>; restoring?: Promise<void>; timer?: ReturnType<typeof setTimeout>;
  connection?: SpeechConnection; abort: AbortController; stop: () => void; stoppedPromise: Promise<void>;
  error?: SpeechError; startedAt: number; firstBuffer: boolean;
};
let captureSequence = 0;
const nextCaptureId = () => `voice-${Date.now().toString(36)}-${++captureSequence}`;
const timingProperties = (timing: VoiceCaptureTiming) => ({
  queue_ms: timing.queueMs, activate_ms: timing.activateMs, engine_ms: timing.engineMs, start_ms: timing.startMs,
  warm: timing.warm, input_route: timing.inputRoute, bluetooth: timing.bluetooth, other_audio: timing.otherAudio,
});

/** Capture is local and independent of transcription. Only this attempt owns native teardown. */
export function createVoiceSession(read: () => VoiceClient) {
  let mounted = false;
  let permissionGranted = false;
  let permissionGeneration = 0;
  let active: Attempt | null = null;
  let meter = createSpeechLevelState();
  const setPhase = (phase: VoicePhase) => read().phase(phase);
  const setRecordingSaved = (saved: boolean) => read().saved(saved);
  const setCaptureWarm = (value: boolean) => read().warm?.(value);
  const supported = Boolean(speechServiceUrl) && voiceCaptureAvailable && (Platform.OS === 'ios' || Platform.OS === 'android');
  const observeCapture = () => {
    const buffers = voiceCapture.onBuffer((buffer) => {
      const op = active;
      if (!op || op.cancelled || op.stopped || !op.recording || buffer.captureId !== op.captureId) return;
      try {
        const pcm = op.pcm.convert(buffer.data, buffer.sampleRate, buffer.channels);
        const bytes = pcm.slice(0, RECORDING_SECONDS * PCM_BYTES_PER_SECOND - op.recording.bytes);
        if (bytes.length) op.recording.append(bytes);
        if (!op.firstBuffer && bytes.length) {
          op.firstBuffer = true;
          analyticsEvents.chatVoiceInputTiming({ stage: 'first_buffer', duration_ms: Date.now() - op.startedAt });
        }
        let energy = 0;
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        for (let i = 0; i < bytes.length; i += 2) energy += (view.getInt16(i, true) / 32768) ** 2;
        const level = processSpeechLevel(meter, Math.min(1, Math.sqrt(energy / Math.max(1, bytes.length / 2)) * 5.5));
        meter = level.state; read().level(level.level);
        if (op.recording.bytes >= RECORDING_SECONDS * PCM_BYTES_PER_SECOND) stopVoiceInput(false);
      } catch (error) { stopCaptureError(error); }
    });
    // Interruptions and lost routes end capture natively; keep and transcribe what was recorded.
    const statuses = voiceCapture.onStatus((status) => {
      const op = active;
      if (op && status.captureId === op.captureId && !op.cancelled && !op.stopped) stopVoiceInput(false);
    });
    return () => { buffers.remove(); statuses.remove(); };
  };
  const currentScopeEnabled = () => read().enabled !== false;
  const current = (op: Attempt) => mounted && !op.cancelled && active === op && op.scope === (read().scope ?? '') && read().enabled !== false;
  const refresh = () => {
    if (!mounted) return;
    try { read().recovery(savedRecordings(read().scope ?? '').length); } catch { /* Retry on next focus. */ }
  };
  const release = (op: Attempt) => {
    clearTimeout(op.timer);
    if (op.restoring) return op.restoring;
    op.restoring = (async () => {
      await op.nativeStart?.catch(() => {});
      if (op.captured) await voiceCapture.stop(op.captureId).catch(() => {});
      try { op.recording?.close(); } catch { op.error ??= new SpeechError('speech_storage'); } finally { op.releaseCapture?.(); }
      if (active === op) read().level(0);
    })();
    return op.restoring;
  };
  // Navigation/background cancellation preserves the journal; explicit discard is separate.
  const suspend = (discard = false) => {
    const op = active;
    if (!op) return;
    op.cancelled = true; op.stopped = true; op.send = false; op.stop(); op.abort.abort(); op.connection?.cancel();
    void release(op).then(() => {
      try { if (op.recording && (discard || op.recording.bytes === 0)) op.recording.discard(); } catch { /* Retain on failed deletion. */ }
      if (active === op) { active = null; if (mounted) { setPhase('idle'); setRecordingSaved(false); refresh(); } }
    });
  };
  const cancelVoiceInput = () => suspend(!active?.stopped);
  const stopVoiceInput = (send = false) => {
    const op = active;
    if (!op || op.cancelled || op.stopped) return;
    if (!op.captured || !op.recording?.bytes) { suspend(); return; }
    op.stopped = true; op.send = send && !op.error; op.stop();
    void release(op);
    if (current(op)) setPhase('transcribing');
  };
  const stopCaptureError = (error: unknown) => {
    const op = active; if (!op || op.cancelled) return;
    op.error = speechError(error); op.stopped = true; op.send = false; op.stop(); op.abort.abort(); op.connection?.cancel();
    void release(op);
  };
  const report = (error: SpeechError, retry?: () => void) => {
    const t = read().t;
    analyticsEvents.chatVoiceInputFailed({ code: error.code, stage: error.code === 'speech_permission' ? 'permissions' : error.code === 'speech_capture_failed' ? 'start' : 'recognition', request_id: error.requestId || undefined });
    const retryAfterMs = error.remainingRetryMs;
    // A permission denial is fully explained by its sentence and the Settings action; the diagnostic
    // code line is for failures support may need to trace.
    const detail = [t(speechErrorCopy(error), { ns: 'chat' }),
      retryAfterMs ? t('Try again in {{seconds}} seconds.', { ns: 'chat', seconds: Math.ceil(retryAfterMs / 1000) }) : '',
      error.code === 'speech_permission' ? '' : `${error.code}${error.requestId ? ` · ${error.requestId}` : ''}`].filter(Boolean).join('\n');
    Alert.alert(t('Voice input failed', { ns: 'chat' }), detail, error.code === 'speech_permission'
      ? [{ text: t('Cancel', { ns: 'common' }), style: 'cancel' }, { text: t('Settings', { ns: 'common' }), onPress: () => { void Linking.openSettings(); } }]
      : [{ text: t('Keep audio', { ns: 'chat' }), style: 'cancel' }, ...(retry ? [{ text: t('Retry', { ns: 'common' }), onPress: retry }] : [])]);
  };
  const run = async (retained?: SpeechRecording) => {
    if (!mounted || active || read().enabled === false) return;
    let stop!: () => void;
    const op: Attempt = { scope: read().scope ?? '', draft: read().input || retained?.metadata.draft || '', pcm: new SpeechPcm(),
      recording: retained, captureId: nextCaptureId(), cancelled: false, stopped: Boolean(retained), send: false, captured: false,
      abort: new AbortController(), stoppedPromise: new Promise<void>((resolve) => { stop = resolve; }), stop: () => stop(),
      startedAt: Date.now(), firstBuffer: false };
    if (retained) op.stop();
    active = op;
    // With permission known, the recorder appears on the press itself while the microphone starts natively.
    const listen = () => { setPhase('listening'); triggerLightImpact(); };
    if (retained) setPhase('transcribing'); else if (permissionGranted) listen();
    setRecordingSaved(false); meter = createSpeechLevelState();
    read().blur?.();
    analyticsEvents.chatVoiceInputTapped({ action: 'start', has_existing_text: Boolean(op.draft.trim()), locale: 'system', source: 'chat_composer' });
    let failure: SpeechError | undefined;
    try {
      if (!speechServiceUrl || !voiceCaptureAvailable) throw new SpeechError('speech_unavailable');
      if (!retained) {
        if (!permissionGranted) {
          const existing = await getRecordingPermissionsAsync();
          if (!current(op)) return;
          // Once the system will not ask again, requesting shows nothing on iOS, and on Android it
          // briefly backgrounds the app, which cancels this attempt before its error is reported: the
          // mic did nothing at all (device review 2026-09-27). Explain and offer Settings instead.
          if (!existing.granted && existing.canAskAgain === false) throw new SpeechError('speech_permission');
          const permission = existing.granted ? existing : await requestRecordingPermissionsAsync();
          if (!current(op)) return;
          permissionGranted = permission.granted;
          if (!permission.granted) throw new SpeechError('speech_permission');
          setCaptureWarm(true); listen();
        }
        op.releaseCapture = await speechCaptureLease.acquire(op.abort.signal);
        if (!current(op)) { op.releaseCapture(); return; }
        op.recording = createRecording(op.scope, op.draft);
        op.captured = true;
        const nativeStart = voiceCapture.start(op.captureId, op.startedAt);
        op.nativeStart = nativeStart;
        let timing: VoiceCaptureTiming;
        try { timing = await nativeStart; } catch { permissionGranted = false; throw new SpeechError('speech_capture_failed'); }
        if (!current(op)) return;
        analyticsEvents.chatVoiceInputTiming({ stage: 'native_started', duration_ms: Date.now() - op.startedAt, ...timingProperties(timing) });
        op.timer = setTimeout(() => stopVoiceInput(false), RECORDING_SECONDS * 1000);
      }
      let text = '';
      try {
        text = await transcribeRecording(op.recording!, op.abort.signal, (connection) => { op.connection = connection; }, () => !op.stopped && !op.cancelled);
      } catch (error) {
        op.error ??= speechError(error); op.send = false;
        // A broken network never stops the microphone or removes the journal.
        if (current(op) && !op.stopped) setRecordingSaved(true);
      }
      await op.stoppedPromise;
      if (op.error) throw op.error;
      if (!current(op)) return;
      if (read().transcript(op.draft, text, op.send) !== false) op.recording!.discard();
    } catch (error) { if (current(op)) failure = speechError(error); }
    finally {
      op.abort.abort(); op.connection?.cancel();
      await release(op);
      try { if (op.recording?.bytes === 0) op.recording.discard(); } catch { /* Preserve files on errors. */ }
      if (active === op) { active = null; if (mounted) { setPhase('idle'); setRecordingSaved(false); refresh(); } }
    }
    // Show retry only after teardown has released the active slot.
    if (failure && mounted && op.scope === (read().scope ?? '') && currentScopeEnabled()) {
      const recording = op.recording;
      let recoverable = false;
      try { recoverable = Boolean(recording && recording.bytes > 0); } catch { /* Recover from the saved entry later. */ }
      report(failure, recording && recoverable ? () => { if (op.scope === (read().scope ?? '')) void run(recording); } : undefined);
    }
  };
  const recoverVoiceInput = () => {
    if (!mounted || active || read().enabled === false) return;
    try {
      const recording = savedRecordings(read().scope ?? '')[0];
      if (!recording) { refresh(); return; }
      const t = read().t, scope = read().scope;
      Alert.alert(t('Saved recording', { ns: 'chat' }), t('Your audio is saved on this device. Retry transcription or delete it.', { ns: 'chat' }), [
        { text: t('Keep audio', { ns: 'chat' }), style: 'cancel' },
        { text: t('Delete', { ns: 'common' }), style: 'destructive', onPress: () => { try { recording.discard(); refresh(); } catch { report(new SpeechError('speech_storage')); } } },
        { text: t('Retry', { ns: 'common' }), onPress: () => { if (scope === read().scope) void run(recording); } },
      ]);
    } catch { report(new SpeechError('speech_storage')); }
  };
  const startVoiceInput = () => {
    try { if (savedRecordings(read().scope ?? '').length) { recoverVoiceInput(); return; } }
    catch { report(new SpeechError('speech_storage')); return; }
    void run();
  };
  function attach() {
    const removeCapture = observeCapture();
    mounted = true;
    const warmPermission = () => {
      const generation = ++permissionGeneration;
      void getRecordingPermissionsAsync().then((permission) => {
        if (!mounted || generation !== permissionGeneration) return;
        permissionGranted = permission.granted; setCaptureWarm(permission.granted);
      }).catch(() => {});
    };
    const warmable = Boolean(speechServiceUrl) && voiceCaptureAvailable;
    if (warmable) warmPermission(); // Never prompts or opens the microphone.
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') { permissionGeneration++; permissionGranted = false; setCaptureWarm(false); suspend(); }
      else { if (warmable) warmPermission(); refresh(); }
    });
    return () => { mounted = false; permissionGeneration++; suspend(); sub.remove(); removeCapture(); };
  }
  return {
    attach, supported, suspend, refresh,
    startVoiceInput, stopVoiceInput, cancelVoiceInput, recoverVoiceInput,
    busy: () => active !== null,
    toggleVoiceInput: () => { if (active) stopVoiceInput(false); else startVoiceInput(); },
  };
}
