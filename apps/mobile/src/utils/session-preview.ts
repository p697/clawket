import type { UiMessage } from '../types/chat';

export type SessionPreviewSnapshot = Readonly<{
  scope: string;
  messages: readonly UiMessage[];
}>;

/** Descriptors are authoritative; fallback keys cover history before roster hydration. */
export function isMainConversation(input: {
  sessionKey: string;
  mainSessionKey?: string | null;
  kind?: string;
}): boolean {
  if (input.kind && input.kind !== 'unknown' && input.kind !== 'global') {
    return input.kind === 'main';
  }
  return input.sessionKey === input.mainSessionKey || input.sessionKey === 'main'
    || /^agent:[^:]+:main$/.test(input.sessionKey);
}

/**
 * Whether a free account may read and continue this conversation in full. A sessions-first Agent
 * (Codex, Claude Code, Pi) has no main conversation: every conversation, including those started
 * on the computer, is free (owner decision 2026-11-30, after six of seven new Codex users could
 * only preview theirs). Other Agents keep their main conversation free and other conversations Pro.
 */
export function isFreeConversation(input: {
  entryMode?: 'sessions';
  sessionKey: string;
  mainSessionKey?: string | null;
  kind?: string;
}): boolean {
  return input.entryMode === 'sessions' || isMainConversation(input);
}

type ConversationSource = {
  project?: string;
  agent: string;
  connection: string;
  showAgent: boolean;
};

/** Keep each display name intact. A project name can itself contain a middle dot. */
export function conversationSourceNames(input: ConversationSource): string[] {
  const context = input.project?.trim() || (input.showAgent ? input.agent : '');
  return [...new Set([context, input.connection.trim() || input.agent].filter(Boolean))];
}

export function conversationSource(input: ConversationSource): string {
  return conversationSourceNames(input).join(' · ');
}

function isBody(message: UiMessage): boolean {
  return (message.role === 'user' || message.role === 'assistant')
    && !message.toolName && !message.approval
    && Boolean(message.text.trim() || message.imageUris?.length || message.fileAttachments?.length);
}

/** Input is newest-first. Freeze the reading window, not streaming updates or approvals. */
export function projectSessionPreview(
  scope: string,
  messages: readonly UiMessage[],
  previous: SessionPreviewSnapshot | null,
  hasMoreHistory: boolean,
): { snapshot: SessionPreviewSnapshot; messages: UiMessage[]; hasHiddenHistory: boolean } {
  const bodies = messages.filter(isBody);
  const selected = previous?.scope === scope && previous.messages.length > 0 ? previous.messages : bodies.slice(0, 2);
  const refreshed = selected.map((saved) => bodies.find((message) => message.id === saved.id
    || (saved.idempotencyKey && message.idempotencyKey === saved.idempotencyKey)) ?? saved);
  const ids = new Set(refreshed.map((message) => message.id));
  const approvals = messages.filter((message) => message.approval?.status === 'pending');
  return {
    snapshot: { scope, messages: refreshed },
    messages: [...approvals, ...refreshed],
    hasHiddenHistory: hasMoreHistory || messages.some((message) => !ids.has(message.id) && !message.approval),
  };
}
