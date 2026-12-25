/** A yes-or-no question from a tool, for `CodexService.answerElicitation(id, allow)`. */
export interface CodexElicitation {
  id: string;
  /** The conversation it was asked in. */
  key: string;
  /** The MCP server that asks, as Codex names it. Show it: the message is the server's own claim, not Codex's. */
  serverName: string;
  /** What computer use wants to operate: a bundle ID or an executable. Allowing it lasts for this conversation when the tool offers that; any other allow is for one time. */
  app?: string;
  /** The tool's own words, complete. */
  message: string;
  /** What the tool adds to its question, such as a warning about the app, complete. Show it. */
  subtitle?: string;
  /** The tool rates what it asks for above its lowest risk. */
  highRisk?: true;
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
  const { serverName, mode, message, requestedSchema, _meta: meta } = params;
  const fields = requestedSchema?.properties, subtitle = meta?.subtitle ?? '';
  if (mode !== 'form' || typeof serverName !== 'string' || !serverName.trim() || typeof message !== 'string' || !message.trim()
    || typeof subtitle !== 'string' || message.length + subtitle.length > SHOWN_LENGTH
    || !fields || typeof fields !== 'object' || Array.isArray(fields) || Object.keys(fields).length
    || (meta?.codex_approval_kind ?? 'mcp_tool_call') !== 'mcp_tool_call' || meta?.['openai/elicitation'] !== undefined) return undefined;
  const { app: target, ...others } = meta?.tool_params ?? {};
  // On Windows, recording the computer's sound is asked for as if it were an app; that yes must not last.
  const recording = meta?.tool_name === 'start_audio_recording' || target === 'computer-audio';
  const app = meta?.connector_id === 'computer-use' && !recording && typeof target === 'string' && target.trim() ? target : undefined;
  const call = app === undefined ? meta?.tool_params ?? {} : others;
  const detail = Object.keys(call).length ? JSON.stringify(call) : undefined;
  if (detail && detail.length > SHOWN_LENGTH) return undefined;
  const lasts = app !== undefined && [meta.persist].flat().includes('session');
  const highRisk = (meta?.riskLevel ?? 'low') !== 'low';
  return { serverName, ...(app !== undefined ? { app } : {}), message, ...(subtitle.trim() ? { subtitle } : {}),
    ...(highRisk ? { highRisk } : {}), ...(detail ? { detail } : {}),
    accept: { action: 'accept', content: {}, _meta: lasts ? { persist: 'session' } : null } };
}
