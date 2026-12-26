import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { FromHost, Up } from '@clawket/inbox';
import { useAppServices } from '../app/services-context';
import { createVoiceSession, type VoiceClient, type VoicePhase } from '../chat/voice-session';
import { destination } from './pages';

type Voice = Extract<FromHost, { t: 'voice' }>;
type Talk = { key: string; scope: string };
type Context = {
  resolve: (key: string) => string | undefined;
  send: (message: FromHost) => void;
  t: VoiceClient['t'];
};

/** The page owns its caret and the draft. Only native code touches the microphone or the audio journal. */
export function pageVoice(read: () => Context, sessionFor = createVoiceSession, now = Date.now) {
  let target: Talk | undefined;
  let listening = false;
  let lostPage = false;
  let phase: VoicePhase = 'idle';
  let notified = false;
  let started = 0;
  let lastLevel = Number.NEGATIVE_INFINITY;
  let terminal = false;
  let kept = false;

  const emit = (state: Voice['state'], data: Partial<Voice> = {}) => {
    if (target && listening) read().send({ t: 'voice', key: target.key, state, ...data });
  };
  const current = () => !!target && read().resolve(target.key) === target.scope;
  const session = sessionFor(() => ({
    scope: target?.scope,
    enabled: current(),
    t: read().t,
    phase(next) {
      phase = next;
      if (next === 'idle') return;
      terminal = false;
      notified = false;
      emit(next === 'listening' ? 'on' : 'writing');
    },
    transcript(_draft, text, send) {
      if (!current() || !listening) return false; // Leave audio in the journal while a page is absent.
      terminal = true;
      emit('done', { text, send: send && !lostPage });
    },
    level(level) {
      if (phase !== 'listening' || !listening || now() - lastLevel < 80) return;
      lastLevel = now();
      emit('on', { level, ms: lastLevel - started });
    },
    saved(saved) {
      if (saved && phase === 'listening') emit('on', { kept: true });
    },
    recovery(count) {
      const had = kept;
      kept = count > 0;
      if (!terminal && phase === 'idle' && (!notified || had !== kept)) {
        emit('failed', kept ? { kept: true } : {});
        notified = true;
      }
    },
  }));

  function focus(key: string) {
    const scope = read().resolve(key);
    if (!scope) return false;
    if (!session.busy()) {
      target = { scope, key };
      terminal = false;
      notified = true;
      kept = false;
      session.refresh();
    }
    return target?.key === key && current();
  }

  function receive(m: Up) {
    switch (m.t) {
      case 'painted':
        listening = true;
        if (session.busy()) emit(phase === 'listening' ? 'on' : phase === 'transcribing' ? 'writing' : 'starting');
        else if (kept) emit('failed', { kept: true });
        return false;
      case 'nav': {
        const key = m.view === 'new' ? 'new' : m.view === 'conv' ? m.key : undefined;
        if (session.busy() && key !== target?.key && !lostPage) session.suspend();
        if (!session.busy()) {
          if (!key) target = undefined;
          else if (target?.key !== key || !current()) focus(key);
        }
        return false;
      }
      case 'voice/start':
        if (!listening || session.busy() || !session.supported || !focus(m.key)) {
          if (m.key !== target?.key || !session.busy()) read().send({ t: 'voice', key: m.key, state: 'failed' });
          return true;
        }
        lostPage = false;
        notified = false;
        lastLevel = Number.NEGATIVE_INFINITY;
        started = now();
        emit('starting');
        session.startVoiceInput();
        // A saved recording opens the existing recovery prompt. Only its Retry may start work.
        if (!session.busy()) {
          emit('failed', kept ? { kept: true } : {});
          notified = true;
        }
        return true;
      case 'voice/stop': session.stopVoiceInput(m.send && !lostPage); return true;
      case 'voice/cancel': session.cancelVoiceInput(); return true;
      default: return false;
    }
  }

  return {
    can: { voice: session.supported },
    attach: session.attach,
    receive,
    reset() { listening = false; lostPage = true; },
    recheck() { if (session.busy() && !current()) session.suspend(); },
  };
}

export function useVoiceActions(send: (m: FromHost) => void, enabled: boolean) {
  const services = useAppServices();
  const ref = useRef<Context>(null);
  const [voice] = useState(() => pageVoice(() => ref.current!));
  useLayoutEffect(() => {
    ref.current = {
      send,
      t: (key, options) => services.translate(key, options),
      resolve(key) {
        if (!enabled || services.activeRouteName !== 'Roster' || services.paywallVisible || services.announcementVisible) return;
        if (key === 'new') return 'client:new';
        const target = destination(services.connections, key);
        if (!target || !services.canAccessRosterAgent(target.connectionId, target.agentId)) return;
        return target.connectionId + ':' + target.sessionKey;
      },
    };
    voice.recheck();
  });
  useEffect(() => enabled ? voice.attach() : undefined, [enabled, voice]);
  return voice;
}
