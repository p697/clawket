import type { AgentAdapter } from '@clawket/agent-protocol';

export type ChatControllerOptions = {
  readOnly?: boolean;
  adapter: AgentAdapter | null;
  routeConnectionId?: string;
  routeAgentId?: string;
  routeSessionKey?: string;
  /** The listed, accessible session may read its local history without an active adapter. */
  readPausedHistory?: boolean;
  /** Only supplied for a live, writable chat on the matching adapter. */
  attachmentDraftScope?: string;
  /** Recheck the original screen's live recipient just before releasing paused work. */
  queueReviewAccess?: () => boolean;
  debugMode?: boolean;
  showAgentAvatar?: boolean;
  chatSessionRequest?: {
    sessionKey: string;
    requestedAt: number;
    sourceRole?: string;
  } | null;
  clearChatSessionRequest?: () => void;
};
