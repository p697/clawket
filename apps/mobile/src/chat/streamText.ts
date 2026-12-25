/** A heading or emphasis marker alone cannot replace the waiting line. */
export function hasVisibleStreamText(text: string): boolean {
  return /[^\s#*_`~>|=+\-]/u.test(text);
}

/** Leave an unfinished link opener to streamMarkdown until its label begins. */
export function canShowLiveText(text: string): boolean {
  return hasVisibleStreamText(text) && !/^\s*!?\[\s*$/.test(text);
}

/** A final payload may contain only the tail, or repeat all earlier text. */
export function finalReplyTail(finalText: string, segments: ReadonlyArray<{ text: string }>, currentTail?: string): string {
  if (currentTail && finalText === currentTail) return finalText;
  let tail = finalText;
  for (const segment of segments) {
    const prefix = segment.text.trim();
    if (!prefix) continue;
    const trimmed = tail.trimStart();
    // Only remove an exact ordered prefix, never a substring or a fuzzy match.
    if (!trimmed.startsWith(prefix)) return finalText;
    tail = trimmed.slice(prefix.length).trimStart();
  }
  return tail;
}

/** A chunk without a mode may repeat the text so far or only add to it. */
export function mergeStreamText(previous: string | null, incoming: string, textMode?: 'snapshot' | 'delta'): string {
  if (textMode === 'snapshot') return incoming;
  if (textMode === 'delta') return `${previous ?? ''}${incoming}`;
  if (!previous || incoming.startsWith(previous)) return incoming;
  if (previous.startsWith(incoming)) return previous;
  return `${previous}${incoming}`;
}

export function validStreamTimestamp(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 8.64e15 ? value : undefined;
}
