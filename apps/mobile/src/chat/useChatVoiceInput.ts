import { type RefObject, useEffect, useRef, useState } from 'react';
import { useSharedValue } from 'react-native-reanimated';
import type { ComposerHandle } from '../components/ui/Composer';
import { voiceCapture } from '../services/speech/voiceCapture';
import { createVoiceSession, type VoicePhase } from './voice-session';

type Props = {
  composerRef: RefObject<ComposerHandle | null>; input: string; setInput: (value: string) => void;
  t: (key: string, options?: Record<string, unknown>) => string;
  scope?: string; enabled?: boolean; onSubmit?: (text: string) => void;
};
/** The native editor keeps its draft join, submission and focus behavior. */
export function useChatVoiceInput(options: Props) {
  const latest = useRef(options);
  latest.current = options;
  const [voiceInputState, setPhase] = useState<VoicePhase>('idle');
  const [voiceRecoveryCount, setRecoveryCount] = useState(0);
  const [voiceRecordingSaved, setRecordingSaved] = useState(false);
  const [captureWarm, setCaptureWarm] = useState(false);
  const voiceInputLevel = useSharedValue(0);
  const [session] = useState(() => createVoiceSession(() => ({
    scope: latest.current.scope, enabled: latest.current.enabled, input: latest.current.input, t: latest.current.t,
    blur: () => latest.current.composerRef.current?.blur(),
    level: (value) => { voiceInputLevel.value = value; },
    phase: setPhase, saved: setRecordingSaved, recovery: setRecoveryCount, warm: setCaptureWarm,
    transcript: (draft, text, send) => {
      const joined = [draft.trimEnd(), text].filter(Boolean).join(' ');
      latest.current.setInput(joined);
      if (send) latest.current.onSubmit?.(joined);
    },
  })));
  const { startVoiceInput, stopVoiceInput, cancelVoiceInput, recoverVoiceInput, toggleVoiceInput, supported } = session;
  useEffect(session.attach, [session]);
  // Focus owns cleanup. Only Android preallocates audio resources before a press.
  useEffect(() => {
    if (!captureWarm || options.enabled === false || !supported) return undefined;
    return voiceCapture.hold();
  }, [captureWarm, options.enabled, supported]);
  useEffect(() => { session.suspend(); session.refresh(); }, [options.scope, options.enabled, session]);
  return {
    startVoiceInput, stopVoiceInput, cancelVoiceInput, recoverVoiceInput, toggleVoiceInput,
    voiceRecoveryCount, voiceRecordingSaved, voiceInputActive: voiceInputState !== 'idle',
    voiceInputDisabled: options.enabled === false, voiceInputLevel, voiceInputState, voiceInputSupported: supported,
  };
}
