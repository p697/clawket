import { useLayoutEffect } from 'react';
import { useShared, useStore } from '../store/hooks';
import type { useSkills } from './skills';
import { VoiceInput } from './voice';

interface Props {
  id: string;
  placeholder: string;
  send(): void;
  shortcut?: () => void;
  skills: ReturnType<typeof useSkills>;
}

/** One editor for an existing conversation and the first message, including tablets with a physical keyboard. */
export function DraftInput({ id, placeholder, send, shortcut, skills }: Props) {
  const { input, prefix } = skills;
  const store = useStore();
  const draft = useShared((s) => s.drafts[id]);
  const text = draft?.text.slice(prefix.length) ?? '';
  useLayoutEffect(() => {
    const el = input.current!;
    let last = '';
    let frame = 0;
    const fit = () => {
      const size = `${el.offsetWidth}/${getComputedStyle(el).fontSize}`;
      if (last === size) return;
      last = size;
      el.style.height = 'auto';
      el.style.height = `${el.scrollHeight}px`;
    };
    fit();
    // Resizing the field changes the conversation's height. Let all its observers finish this frame first.
    const watch = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fit);
    });
    watch.observe(el);
    return () => {
      watch.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [text, placeholder]);
  return (
    <>
      <textarea ref={input} rows={1} dir="auto" aria-label={placeholder} placeholder={placeholder} value={text}
        onChange={(e) => store.draft(id, { ...store.now().drafts[id], text: prefix + e.target.value })}
        onKeyDown={(e) => {
          if (skills.key(e)) return;
          if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229) return;
          // A virtual keyboard has no physical key code. Keep Return there for a new line.
          if (!e.code && !e.ctrlKey && !e.metaKey) return;
          e.preventDefault();
          if (!e.repeat) send();
        }} />
      <VoiceInput id={id} input={input} offset={prefix.length} send={send} shortcut={shortcut} />
    </>
  );
}
