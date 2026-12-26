import { useLayoutEffect, useRef } from 'react';
import { useShared, useStore } from '../store/hooks';

interface Props {
  id: string;
  placeholder: string;
  send(): void;
}

/** One editor for an existing conversation and the first message, including tablets with a physical keyboard. */
export function DraftInput({ id, placeholder, send }: Props) {
  const input = useRef<HTMLTextAreaElement>(null);
  const store = useStore();
  const draft = useShared((s) => s.drafts[id]);
  const text = draft?.text ?? '';
  useLayoutEffect(() => {
    const el = input.current!;
    let width = 0;
    const fit = () => {
      if (width && width === el.clientWidth) return;
      width = el.clientWidth;
      el.style.height = 'auto';
      el.style.height = `${el.scrollHeight}px`;
    };
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(el);
    return () => watch.disconnect();
  }, [text, placeholder]);
  return (
    <textarea ref={input} rows={1} dir="auto" aria-label={placeholder} placeholder={placeholder} value={text}
      onChange={(e) => store.draft(id, { ...store.now().drafts[id], text: e.target.value })}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229) return;
        // A virtual keyboard has no physical key code. Keep Return there for a new line.
        if (!e.code && !e.ctrlKey && !e.metaKey) return;
        e.preventDefault();
        if (!e.repeat) send();
      }} />
  );
}
