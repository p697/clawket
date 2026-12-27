import type { AgentAdapter } from '@clawket/agent-protocol';
import { sha256 } from 'js-sha256';
import { exportFileName, sanitizeUserMessageText, stableExport, type ConversationExport } from '@clawket/inbox';

export { formatConversationExport, type ConversationExport } from '@clawket/inbox';

export async function loadConversationExport(adapter: AgentAdapter, key: string, title: string, signal: AbortSignal): Promise<ConversationExport> {
  return stableExport(key, title, async (cursor) => {
    const page = await adapter.loadSession(key, { limit: 100, ...(cursor ? { cursor } : {}) });
    return {
      key: page.key, sessionId: page.sessionId, cursor: page.nextCursor, running: !!page.hasActiveRun,
      rows: page.messages.map(({ id, role, text, attachments, timestampMs, tool }) => ({
        id, signature: sha256(JSON.stringify({ id, role, text, attachments })),
        length: text.length + (attachments ?? []).reduce((sum, item) => sum + (item.name?.length ?? 0), 0),
        ...(!tool && (role === 'user' || role === 'assistant') && { entry: {
          role, text: role === 'user' ? sanitizeUserMessageText(text) : text,
          ...(timestampMs ? { timestampMs } : {}),
          attachments: (attachments ?? []).map(item => item.name ? exportFileName(item.name) || item.mimeType : item.mimeType),
        } }),
      })),
    };
  }, signal);
}
