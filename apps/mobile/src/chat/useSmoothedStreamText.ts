import { useEffect, useRef, useState } from 'react';
import { useReducedMotion } from 'react-native-reanimated';
import {
  createStreamTextPacer,
  emitStrideForLength,
  SMOOTHED_STREAM_TEXT_TICK_MS,
  type StreamTextPacer,
} from './streamTextPacer';

/**
 * Smooths chunky streaming message text into a steady, word-aligned
 * typewriter flow driven by one 33ms interval while words can advance.
 *
 * Fast path: when the message is not streaming and no catch-up animation is
 * in flight, the hook returns `targetText` directly and owns no pacer and no
 * timers, so history messages render with zero overhead. Rows recycled onto
 * a different message (non-prefix target) snap instantly via the pacer's
 * setTarget semantics plus a render-time prefix guard.
 */
export function useSmoothedStreamText(targetText: string, isStreaming: boolean): string {
  const pacerRef = useRef<StreamTextPacer | null>(null);
  const [animatedText, setAnimatedText] = useState('');
  // The run can pause for a tool or a new word. Keep its pacer and visible
  // prefix in that case, without waking the JS thread every 33 ms.
  const [phase, setPhase] = useState<'idle' | 'waiting' | 'playing'>('idle');
  const lastOutputRef = useRef(targetText);
  const tickCountRef = useRef(0);
  const targetLengthRef = useRef(targetText.length);
  targetLengthRef.current = targetText.length;
  // With the system reduce-motion preference on, the typewriter reveal is
  // skipped entirely: chunks render as they arrive and no timers run (the
  // native tail fade honors the same preference on its side).
  const reducedMotion = useReducedMotion();

  useEffect(() => {
    if (!reducedMotion) return;
    pacerRef.current = null;
    setPhase('idle');
  }, [reducedMotion]);

  useEffect(() => {
    if (reducedMotion) return;
    let pacer = pacerRef.current;
    if (pacer === null) {
      if (!isStreaming) return;
      // Seed with the text already on screen so a stream resuming on the
      // same message does not replay it from the beginning.
      pacer = createStreamTextPacer({ initialText: lastOutputRef.current });
      pacerRef.current = pacer;
      tickCountRef.current = 0;
    }
    pacer.setTarget(targetText, isStreaming);
    const next = pacer.tick(Date.now());
    setAnimatedText((previous) => (previous === next ? previous : next));
    if (pacer.isSettled()) {
      pacerRef.current = null;
      setPhase('idle');
    } else {
      setPhase(pacer.canAdvance() ? 'playing' : 'waiting');
    }
  }, [reducedMotion, targetText, isStreaming]);

  const active = !reducedMotion && (isStreaming || phase !== 'idle');
  const playing = !reducedMotion && phase === 'playing';

  useEffect(() => {
    if (!playing) return;
    const intervalId = setInterval(() => {
      const pacer = pacerRef.current;
      if (pacer === null) return;
      const next = pacer.tick(Date.now());
      const pause = !pacer.canAdvance();
      tickCountRef.current += 1;
      // Always publish the last available word before parking the interval.
      if (pause || tickCountRef.current % emitStrideForLength(targetLengthRef.current) === 0) {
        setAnimatedText((previous) => (previous === next ? previous : next));
      }
      if (pause) {
        if (pacer.isSettled()) {
          pacerRef.current = null;
          setPhase('idle');
        } else {
          setPhase('waiting');
        }
      }
    }, SMOOTHED_STREAM_TEXT_TICK_MS);
    return () => clearInterval(intervalId);
  }, [playing]);

  // The prefix guard prevents one frame of stale text when FlashList recycles
  // this row onto another message before the effects above have caught up.
  const output =
    active && pacerRef.current !== null && targetText.startsWith(animatedText)
      ? animatedText
      : targetText;
  lastOutputRef.current = output;
  return output;
}
