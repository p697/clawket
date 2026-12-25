/** A yes-or-no question from a tool, for `CodexService.answerElicitation(id, allow)`. */
export interface CodexElicitation {
  id: string;
  /** The conversation it was asked in. */
  key: string;
  /** What computer use wants to operate: a bundle ID or an executable. Allowing it lasts for this conversation when the tool offers that; any other allow is for one time. */
  app?: string;
  /** The tool's own words, complete. */
  message: string;
  /** What the tool would be called with, complete, as JSON. Show it: the message need not mention it. */
  detail?: string;
}

/** As for a command: longer than this cannot be shown, so it is not asked. */
const SHOWN_LENGTH = 128_000;
export const DECLINED_ELICITATION = { action: 'decline', content: null, _meta: null };

/**
 * What a user can answer with a bare yes or no, and the answer that says yes.
 * Everything else stays refused: a link to open, fields to fill in, an identity
 * check, a sign-in, a plugin to install, or a form hidden in the metadata would
 * all take the same "accept" for something nobody was shown.
 */
export function plainElicitation(params: any): (Omit<CodexElicitation, 'id' | 'key'> & { accept: object }) | undefined {
  const { mode, message, requestedSchema, _meta: meta } = params;
  const fields = requestedSchema?.properties;
  if (mode !== 'form' || typeof message !== 'string' || !message.trim() || message.length > SHOWN_LENGTH
    || !fields || typeof fields !== 'object' || Array.isArray(fields) || Object.keys(fields).length
    || (meta?.codex_approval_kind ?? 'mcp_tool_call') !== 'mcp_tool_call' || meta?.['openai/elicitation'] !== undefined) return undefined;
  const { app: target, ...others } = meta?.tool_params ?? {};
  const app = meta?.connector_id === 'computer-use' && typeof target === 'string' && target.trim() ? target : undefined;
  const call = app === undefined ? meta?.tool_params ?? {} : others;
  const detail = Object.keys(call).length ? JSON.stringify(call) : undefined;
  if (detail && detail.length > SHOWN_LENGTH) return undefined;
  const lasts = app !== undefined && [meta.persist].flat().includes('session');
  return { ...(app !== undefined ? { app } : {}), message, ...(detail ? { detail } : {}),
    accept: { action: 'accept', content: {}, _meta: lasts ? { persist: 'session' } : null } };
}
