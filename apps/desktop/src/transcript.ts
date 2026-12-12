import type { ChatMessage } from '@clawket/agent-protocol';

// Some runtimes stream tools and a reply before writing the user's prompt to history.
// Place the local copy at the original send boundary, never after the agent's response.
export type Echo = {
  nonce: string;
  after?: string;
  text: string;
  image?: NonNullable<ChatMessage['attachments']>[number];
};
export function withEcho(messages: ChatMessage[], echo?: Echo) {
  if (!echo || messages.some((m) => m.idempotencyKey === echo.nonce)) return messages;
  const at = echo.after === undefined ? 0 : messages.findLastIndex((m) => m.id === echo.after) + 1;
  if (!at && echo.after !== undefined) return messages;
  const first = messages.slice(at).find((m) => m.role === 'user');
  if (first && !first.idempotencyKey && first.text === echo.text) return messages;
  const row: ChatMessage = {
    id: 'local-' + echo.nonce,
    role: 'user',
    text: echo.text,
    attachments: echo.image ? [echo.image] : undefined,
  };
  return [...messages.slice(0, at), row, ...messages.slice(at)];
}
