/*
 * What Clawket's own sources write into a history as `system` rows. The sentence is the wire format:
 * released bridges and the phone's gateway mapping send it, and every client recognizes it by its text.
 */

/** OpenClaw transcript boundaries, normalized by the phone's `mapGatewayHistoryMessage`. */
const TRANSCRIPT_BOUNDARIES: ReadonlySet<string> = new Set(['Session reset', 'Context compacted']);

/**
 * A transcript boundary is part of the conversation: unlike other system
 * notices it is cached with the messages, so it paints with them on entry.
 */
export function isTranscriptBoundaryNotice(message: Readonly<{ role: string; text: string }>): boolean {
  return message.role === 'system' && TRANSCRIPT_BOUNDARIES.has(message.text);
}
