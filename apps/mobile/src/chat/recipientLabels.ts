import { formatPreviewLine } from '../utils/message-display';

export type RecipientLabel = Readonly<{ text: string; ordinal?: number }>;

/** Only an unresolved tie needs a snippet. Pickers display and search this
 * same plain line, never the raw body, markup or a destination draft. */
export function recipientPreview(ordinal: number | undefined, preview?: string | null): string {
  return ordinal ? formatPreviewLine(preview) || '' : '';
}

export function numberedLabel(name: string, number?: number): string {
  return number ? `${name} #${number}` : name;
}

/** Add context only where a chat title alone is ambiguous. Callers pass
 * authorized rows and display names. Private keys only determine tie order. */
export function recipientLabels<T>(
  rows: readonly T[],
  title: (row: T) => string,
  context: (row: T) => string,
  identity: (row: T) => string,
) {
  const byTitle = new Map<string, T[]>();
  const labels = new Map<T, RecipientLabel>();
  for (const row of rows) {
    const key = title(row).trim().replace(/\s+/g, ' ').toLowerCase();
    const others = byTitle.get(key);
    if (others) others.push(row);
    else byTitle.set(key, [row]);
  }
  for (const group of byTitle.values()) {
    if (group.length === 1) continue;
    const byContext = new Map<string, T[]>();
    for (const row of group) {
      const text = context(row).trim();
      const others = byContext.get(text);
      if (others) others.push(row);
      else byContext.set(text, [row]);
    }
    for (const [text, peers] of byContext) {
      if (peers.length === 1) labels.set(peers[0]!, { text });
      else {
        const keys = peers.map(row => ({ row, key: identity(row) }));
        keys.sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
        keys.forEach(({ row }, index) => labels.set(row, { text, ordinal: index + 1 }));
      }
    }
  }
  return labels;
}
