import type { ChatMessage } from '@clawket/agent-protocol';
import { stripOpenClawMediaDirectives } from './files';
import { extractHistoryAttachments } from './gateway-attachments';
import { extractHistoryText, isSendIdentity, mapGatewayHistoryMessage } from './gateway-history';
import { stripCliResumeContext, stripOpenClawInputContext } from './spoken';

/**
 * Fast non-cryptographic string hash (djb2 variant).
 * Produces a short hex digest suitable for dedup IDs.
 */
function djb2Hash(str: string): string {
  let hash = 5381;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) + hash + str.charCodeAt(i)) >>> 0;
  }
  return hash.toString(16);
}

export function stableMessageId(role: string, timestampMs: number, text: string): string {
  const textHash = djb2Hash(text);
  return `h_${role}_${timestampMs}_${textHash}`;
}

/** OpenClaw CLI imports can persist both tool-separated text and a final rollup. */
export function preserveOpenClawCliHistorySegments(
  sessionKey: string, values: unknown[], messages: ChatMessage[],
): ChatMessage[] {
  const redundantIds = new Set<string>();
  // A resumed CLI can echo the just-persisted mobile input into chat.history.
  // Require adjacent wire rows, our send identity, an exact resume envelope,
  // text-only content and a bounded forward timestamp; never dedupe by text alone.
  values.forEach((value, index) => {
    const previous = values[index - 1];
    if (!isRecord(value) || !isRecord(previous)) return;
    const meta = isRecord(value.__openclaw) ? value.__openclaw : {};
    const original = mapGatewayHistoryMessage(sessionKey, previous, index - 1);
    const echo = mapGatewayHistoryMessage(sessionKey, value, index);
    const textOnly = (content: unknown) => typeof content === 'string'
      || (Array.isArray(content) && content.every(block => isRecord(block) && block.type === 'text'));
    if (original?.role !== 'user' || echo?.role !== 'user'
      || !isRecord(previous.__openclaw) || previous.__openclaw.importedFrom
      || !isSendIdentity(original.idempotencyKey)
      || meta.importedFrom !== 'claude-cli' || !readNonEmptyString(meta.cliSessionId)
      || !(readNonEmptyString(value.id) || readNonEmptyString(meta.id))
      || echo.idempotencyKey || !textOnly(previous.content) || !textOnly(value.content)
      || original.timestampMs === undefined || echo.timestampMs === undefined
      || echo.timestampMs < original.timestampMs || echo.timestampMs - original.timestampMs > 60_000) return;
    const raw = extractHistoryText(value.content);
    const prompt = stripOpenClawInputContext(stripCliResumeContext(raw));
    if (prompt !== raw && prompt.trim() && prompt.trim() === original.text.trim()) {
      redundantIds.add(echo.id);
      redundantIds.add(stableMessageId('user', echo.timestampMs, raw));
    }
  });
  const finalMetadata = new Map<string, ChatMessage>();
  let userSendKey: string | undefined;
  let cliSessionId: string | undefined;
  let segments: ChatMessage[] = [];
  const normalized = (text: string) => text.replace(/\s+/g, ' ').trim();
  values.forEach((value, index) => {
    if (!isRecord(value)) return;
    const meta = isRecord(value.__openclaw) ? value.__openclaw : {};
    const message = mapGatewayHistoryMessage(sessionKey, value, index);
    if (!message) return;
    if (redundantIds.has(message.id)) return;
    if (value.role === 'user' && message.text.trim()) {
      userSendKey = readNonEmptyString(meta.idempotencyKey)?.replace(/:user$/, '');
      cliSessionId = undefined;
      segments = [];
      return;
    }
    if (value.role !== 'assistant') return;
    if (meta.importedFrom === 'claude-cli') {
      const source = readNonEmptyString(meta.cliSessionId);
      if (cliSessionId && cliSessionId !== source) segments = [];
      cliSessionId = source;
      if (message.role === 'assistant' && message.text.trim()) segments.push(message);
      return;
    }
    const textOnly = typeof value.content === 'string' || (Array.isArray(value.content)
      && value.content.every(block => isRecord(block) && block.type === 'text'));
    const managed = message.attachments?.length && message.attachments.every(a => a.artifactId);
    const deliveryOnly = managed && Array.isArray(value.content) && value.content.every(block => isRecord(block)
      && (block.type === 'text' || extractHistoryAttachments([block]).some(a => a.artifactId)));
    const comparable = (text: string) => normalized(managed ? stripOpenClawMediaDirectives(text) : text);
    if (userSendKey && cliSessionId && segments.length && (textOnly || deliveryOnly)
      && value.provider === 'claude-cli' && meta.idempotencyKey === `cli-assistant:${userSendKey}`
      && comparable(message.text) === comparable(segments.map(segment => segment.text).join('\n\n'))) {
      redundantIds.add(message.id);
      if (managed) {
        // Exact native run provenance retires the stripped, optimistic live final too.
        for (const cached of messages) if (cached.id === `final_${userSendKey}`
          && cached.role === 'assistant' && comparable(cached.text) === comparable(message.text)) redundantIds.add(cached.id);
      }
      finalMetadata.set(segments[segments.length - 1].id, message);
    }
    segments = [];
  });
  return messages.filter(message => !redundantIds.has(message.id)).map(message => {
    const final = finalMetadata.get(message.id);
    return final ? { ...message, usage: final.usage ?? message.usage,
      ...(final.attachments?.some(a => a.artifactId) ? {
        text: stripOpenClawMediaDirectives(message.text).trim(),
        attachments: final.attachments, idempotencyKey: final.idempotencyKey,
      } : {}),
    } : message;
  });
}

function readNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
