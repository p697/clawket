// OpenClaw transcript boundaries, normalized by `mapGatewayHistoryMessage`.
const TRANSCRIPT_BOUNDARY_NOTICES: ReadonlySet<string> = new Set(['Session reset', 'Context compacted']);

/**
 * A transcript boundary is part of the conversation: unlike other system
 * notices it is cached with the messages, so it paints with them on entry.
 */
export function isTranscriptBoundaryNotice(message: Readonly<{ role: string; text: string }>): boolean {
  return message.role === 'system' && TRANSCRIPT_BOUNDARY_NOTICES.has(message.text);
}

// Bridge 3.1.24 sends a session-scoped server error before the failed terminal.
const DEEPSEEK_REPLY_FAILURES = new Map([
  ['DeepSeek Harness has no usable sign-in on the computer. Sign in or add an API key in the DeepSeek Harness app, then send again.',
    'Sign in to DeepSeek Harness or configure its API key on your computer, then resend this message.'],
  ['The DeepSeek account has insufficient balance.', 'The model account has insufficient credits or quota.'],
  ['DeepSeek Harness stopped while replying. Send again to continue.', "The agent couldn't complete this reply. Please try again."],
  ['DeepSeek Harness could not finish this reply. Check the computer, then send again.', "The agent couldn't complete this reply. Please try again."],
]);

export function deepSeekReplyFailureNotice(reason: string, runId: string, timestampMs: number) {
  const text = DEEPSEEK_REPLY_FAILURES.get(reason);
  if (!text) return undefined;
  return { id: `dsh-reply-error:${runId}`, role: 'system' as const, text, timestampMs };
}

export function isDeepSeekReplyFailureNotice(message: { id: string; role: string; text: string }): boolean {
  return message.role === 'system' && message.id.startsWith('dsh-reply-error:')
    && Array.from(DEEPSEEK_REPLY_FAILURES.values()).includes(message.text);
}

// Call only for normalized system notices. User/assistant text stays verbatim.
// Keep literal keys and namespaces visible to the locale-pruning check.
export function localizeAgentSystemNotice(
  text: string,
  t: (key: string, options: { ns: 'chat' }) => string,
): string {
  switch (text) {
    case 'Sign in to DeepSeek Harness or configure its API key on your computer, then resend this message.':
      return t('Sign in to DeepSeek Harness or configure its API key on your computer, then resend this message.', { ns: 'chat' });
    case 'Model authentication failed. Sign in again on your computer.':
      return t('Model authentication failed. Sign in again on your computer.', { ns: 'chat' });
    case 'Claude Code on your computer needs to sign in. Run claude auth login in a terminal there; Claude Desktop’s sign-in isn’t shared with other apps.':
      return t('Claude Code on your computer needs to sign in. Run claude auth login in a terminal there; Claude Desktop’s sign-in isn’t shared with other apps.', { ns: 'chat' });
    case 'The model account has insufficient credits or quota.':
      return t('The model account has insufficient credits or quota.', { ns: 'chat' });
    case 'The model is rate limited. Try again shortly.':
      return t('The model is rate limited. Try again shortly.', { ns: 'chat' });
    case 'This model is unavailable in the current Codex runtime. Choose another model or update Codex on your computer.':
      return t('This model is unavailable in the current Codex runtime. Choose another model or update Codex on your computer.', { ns: 'chat' });
    case "The agent couldn't complete this reply. Please try again.":
      return t("The agent couldn't complete this reply. Please try again.", { ns: 'chat' });
    // OpenClaw transcript boundaries, normalized by `mapGatewayHistoryMessage`.
    case 'Session reset':
      return t('Session reset', { ns: 'chat' });
    case 'Context compacted':
      return t('Context compacted', { ns: 'chat' });
    // OpenClaw's `[System]` continuation prompts, normalized by `withSystemEvents`.
    case 'The Agent carried on after the Gateway restarted':
      return t('The Agent carried on after the Gateway restarted', { ns: 'chat' });
    case 'System message':
      return t('System message', { ns: 'chat' });
    default:
      return text;
  }
}
