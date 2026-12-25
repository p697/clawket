/**
 * Adds text that arrived from outside the composer (a share, a link, an input
 * the Agent gave back) after the user's own draft. Never replaces the draft,
 * and never adds the same text twice.
 */
export function appendDraftText(draft: string, text: string): string {
  return draft.includes(text) ? draft : [draft, text].filter(Boolean).join('\n\n');
}
