import type { Draft, FromHost, UiHost } from '@clawket/inbox';
import { createContext, type ReactNode, type RefObject, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useChatHost } from '../conversation/context';
import { t } from '../i18n/t';
import { Icon } from '../parts/icons';
import { useStore } from '../store/hooks';

type Voice = Extract<FromHost, { t: 'voice' }>;
interface Capture {
  id: string;
  input: HTMLTextAreaElement;
  draft?: Draft;
  at: number;
  end: number;
  stop?: boolean;
  sentStop?: true;
  cancelled?: true;
}
interface Done {
  input: HTMLTextAreaElement;
  draft: Draft;
  caret: number;
  send: boolean;
}
interface Mic {
  now?: Voice;
  done?: Done;
  start(id: string, input: HTMLTextAreaElement, offset: number): void;
  cancel(): void;
  stop(send: boolean): void;
  wrote(): void;
}

const Recording = createContext<Mic | undefined>(undefined);

function gap(before: string, after: string) {
  if (!before || !after || /[\s([{（【]$/u.test(before) || /^[\s,.!?:;。，、；！？）】]/u.test(after)) return '';
  // Chinese and Japanese text does not gain spaces at the caret.
  return /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}。！？、，]$/u.test(before)
    || /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(after) ? '' : ' ';
}

/** Always keep a later edit. A recovered recording has no current selection and can never send itself. */
function insert(draft: Draft | undefined, words: string, target?: Capture) {
  const text = draft?.text ?? '';
  const same = target && target.draft === draft && target.input.isConnected;
  const before = text.slice(0, same ? target.at : text.length);
  const after = same ? text.slice(target.end) : '';
  const spoken = before + gap(before, words) + words;
  const result = spoken + gap(words, after) + after;
  return { updated: { ...draft, text: result }, caret: spoken.length, same };
}

/** One listener stays mounted when a reply, room or editor disappears during transcription. */
export function VoiceHost({ host, children }: { host: UiHost; children: ReactNode }) {
  const store = useStore();
  const [now, show] = useState<Voice>();
  const [done, complete] = useState<Done>();
  const capture = useRef<Capture>(undefined);
  useLayoutEffect(() => host.on((event) => {
    if (event.t !== 'voice' || host.kind !== 'phone') return;
    const { state, key } = event;
    const target = capture.current?.id === key ? capture.current : undefined;
    if (state === 'failed' || state === 'done') {
      if (target) capture.current = undefined;
      show((old) => old && old.key !== key ? old : state === 'failed' && event.kept ? event : undefined);
      if (state === 'failed' && event.why) store.toast(event.why);
      if (state !== 'done' || !event.text || target?.cancelled) return;
      const { updated, caret, same } = insert(store.now().drafts[key], event.text, target);
      store.draft(key, updated);
      if (target && same) complete({ input: target.input, draft: store.now().drafts[key], caret, send: !!(target.stop && event.send) });
    } else {
      if (target?.cancelled) return;
      show(event);
      if (state === 'on' && target?.stop !== undefined && !target.sentStop) {
        target.sentStop = true;
        host.send({ t: 'voice/stop', send: target.stop });
      }
    }
  }), [host, store]);
  const start = (id: string, input: HTMLTextAreaElement, offset: number) => {
    if (!host.can.voice || host.kind !== 'phone' || capture.current || (now && now.state !== 'failed')) return;
    const at = input.selectionStart + offset;
    capture.current = { id, input, at, end: input.selectionEnd + offset, draft: store.now().drafts[id] };
    show({ t: 'voice', key: id, state: 'starting' });
    host.send({ t: 'voice/start', key: id, at });
  };
  const cancel = () => {
    if (capture.current) capture.current.cancelled = true;
    host.send({ t: 'voice/cancel' });
    show(undefined);
  };
  const stop = (send: boolean) => {
    if (capture.current?.stop !== undefined) return;
    if (capture.current) capture.current.stop = send;
    if (now?.state === 'on') {
      if (capture.current) capture.current.sentStop = true;
      host.send({ t: 'voice/stop', send });
    }
  };
  return (
    <Recording value={{ now, done, start, cancel, stop, wrote: () => complete(undefined) }}>
      {children}
    </Recording>
  );
}

interface Props {
  id: string;
  input: RefObject<HTMLTextAreaElement | null>;
  offset: number;
  send(): void;
  shortcut?: () => void;
}

/** Tap to dictate, hold and release to insert. Only the separate Send button asks for delivery. */
export function VoiceInput({ id, input, offset, send, shortcut }: Props) {
  const host = useChatHost();
  const store = useStore();
  const mic = useContext(Recording)!;
  const { done } = mic;
  const began = useRef<number>(undefined);
  const can = host.kind === 'phone' && host.can.voice;
  const voice = mic.now?.key === id ? mic.now : undefined;
  const active = voice && voice.state !== 'failed';
  const listening = voice?.state === 'on';
  useLayoutEffect(() => {
    if (!done || done.input !== input.current) return;
    mic.wrote();
    if (done.draft !== store.now().drafts[id]) return;
    if (done.send && !document.hidden && !document.querySelector('[aria-modal=true]')) send();
    else done.input.setSelectionRange(done.caret - offset, done.caret - offset);
  }, [done, id, input, store, send, mic]);
  useEffect(() => {
    if (can && shortcut && input.current) {
      shortcut();
      input.current.setSelectionRange(input.current.value.length, input.current.value.length);
      mic.start(id, input.current, offset);
    }
  }, [shortcut, can]);
  if (!can) return null;
  const label = active ? t('composer.stopVoice') : voice?.kept ? t('composer.savedRecording') : t('composer.voice');
  const press = () => {
    if (active) mic.stop(false);
    else if (input.current) mic.start(id, input.current, offset);
  };
  const seconds = Math.floor((voice?.ms ?? 0) / 1000);
  return (
    <div className={active ? 'microphone liveMic' : 'microphone'}>
      {active && <>
        <button className="ib" aria-label={t('parts.cancel')} onClick={mic.cancel}><Icon name="x" /></button>
        <span role="status">{t(voice.state === 'writing' ? 'composer.transcribing' : 'composer.listening')}</span>
        {listening && <time dir="ltr">{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</time>}
      </>}
      <button className={voice?.state === 'failed' && voice.kept ? 'ib record kept' : 'ib record'}
        title={label} aria-label={label} disabled={voice?.state === 'writing'}
        onPointerDown={(event) => {
          if (event.button !== 0 || !event.isPrimary) return;
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          began.current = active ? undefined : Date.now();
          press();
        }}
        onPointerUp={() => {
          if (began.current !== undefined && Date.now() - began.current >= 350) mic.stop(false);
          began.current = undefined;
        }}
        onPointerCancel={() => { if (began.current !== undefined) mic.stop(false); began.current = undefined; }}
        onClick={(event) => { if (event.detail === 0) press(); }}>
        <Icon name={active ? 'stop' : 'mic'} />
      </button>
      {active && <button className="ib sendVoice" aria-label={t('composer.send')} disabled={!listening} onClick={() => mic.stop(true)}>
        <Icon name="send" />
      </button>}
    </div>
  );
}
