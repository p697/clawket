import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { sha256 } from 'js-sha256';
import { draftQuote, quoteBlock, type MessageQuote } from '../../chat/messageQuote';
import type { UiMessage } from '../../types/chat';
import { sanitizeDisplayText, sanitizeUserMessageText } from '../../utils/chat-message';

export function messageBody(message: UiMessage): string {
  if (message.role === 'assistant') return sanitizeDisplayText(message.text);
  if (message.role === 'user') return sanitizeUserMessageText(message.text);
  return message.text;
}

type Editor = Readonly<{
  owner: object;
  draftScope?: string;
  enabled: boolean;
  input: string;
  skill: string;
  setInput(value: string): void;
  focus(): void;
  isCurrent(): boolean;
}>;

// Retain just the presentation of recent departures, not a second copy of
// the text. A different chat or a changed draft must never inherit a chip.
const recent = new Map<string, string>();

export function useQuotedReply(editor: Editor) {
  const { owner, input, skill, draftScope } = editor;
  const [selected, select] = useState<{ owner: object; block: string; text: string }>();
  const body = input.slice(skill.length);
  const quote = selected?.owner === owner && body.startsWith(selected.block) ? selected : undefined;
  const view = useRef({ input, body, quote });
  useLayoutEffect(() => {
    view.current = { input, body, quote };
    if (selected && !quote) select(undefined);
  }, [input, body, selected, quote]);
  // Check only once as a previously loaded scope becomes editable. A later
  // paste into an empty editor is always literal. Hash only on navigation.
  useLayoutEffect(() => {
    if (!draftScope) return;
    const key = sha256(draftScope);
    const digest = recent.get(key);
    recent.delete(key);
    if (digest && sha256(key + view.current.input) === digest) {
      const saved = draftQuote(view.current.body);
      if (saved) {
        // A forward can arrive in a passive effect of this very render.
        // Reserve the existing quote before React commits its preview.
        const restored = { ...saved, owner };
        view.current = { ...view.current, quote: restored };
        select(restored);
      }
    }
    return () => {
      const last = view.current;
      if (!last.quote) return;
      recent.set(key, sha256(key + last.input));
      if (recent.size > 32) recent.delete(recent.keys().next().value!);
    };
  }, [draftScope, owner]);
  const enabled = editor.enabled && !quote;
  // A lifted message closes with an animation. By the time its callback
  // fires, the user may be in another chat or have entered more text.
  const current = useRef<Editor | null>(null);
  useLayoutEffect(() => {
    current.current = enabled ? editor : null;
    return () => { current.current = null; };
  });
  const accept = useCallback(({ text, attribution }: MessageQuote) => {
    const latest = current.current;
    if (!latest || latest.owner !== owner || view.current.quote || !latest.isCurrent()) return false;
    const block = quoteBlock({ text, attribution });
    if (!block) return false;
    current.current = null;
    select({ owner, block, text: attribution ? attribution + ' · ' + text : text });
    latest.setInput(latest.skill + block + latest.input.slice(latest.skill.length));
    latest.focus();
    return true;
  }, [owner]);
  const insert = useCallback((message: UiMessage, passage?: string) => {
    if (message.streaming || message.delivery || message.toolName
      || (message.role !== 'assistant' && message.role !== 'user')) return;
    accept({ text: passage ?? messageBody(message) });
  }, [accept]);
  const note = quote ? body.slice(quote.block.length) : body;
  return {
    body,
    note,
    quote: quote?.text,
    accept: enabled ? accept : undefined,
    insert: enabled ? insert : undefined,
    edit: () => { select(undefined); editor.focus(); },
    remove: () => {
      if (!quote || !editor.isCurrent()) return;
      select(undefined);
      editor.setInput(skill + note);
      editor.focus();
    },
    write: (value: string) => editor.setInput(skill + (quote?.block ?? '') + value),
    clear: () => { select(undefined); editor.setInput(''); },
  };
}
