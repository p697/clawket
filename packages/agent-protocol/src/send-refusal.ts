/**
 * A message a coding Agent's Bridge refused before handing it to the Agent.
 *
 * Every sentence below is written by the Bridge and thrown while `chat.send` is
 * still preparing the conversation, before the prompt is recorded or dispatched.
 * Matching one is therefore proof that nothing was sent. Add a sentence only
 * after checking where it is thrown. A sentence of a released Bridge stays here:
 * clients meet older Bridges.
 */
export const SEND_REFUSALS = [
  'send_in_use',
  'send_task_running',
  'send_folder_access',
  'send_agent_start',
  'send_settings_unconfirmed',
  'send_node_outdated',
  'send_bridge_outdated',
] as const;
export type SendRefusal = (typeof SEND_REFUSALS)[number];

const SENTENCES: ReadonlyMap<string, SendRefusal> = new Map([
  ['This conversation is in use by Codex on your computer. Send again when it is idle there.', 'send_in_use'],
  ['This conversation is controlled by another Codex process. Continue there or release it before trying again.', 'send_in_use'],
  ['This conversation is still open in Claude. Close that conversation on your computer, then try again.', 'send_in_use'],
  ['A native task may still be running. Continue it on your computer.', 'send_task_running'],
  ['Claude Code did not start in this folder. If your Mac is asking whether it may access the folder, allow it on the computer, then send again.', 'send_folder_access'],
  ['Claude Code could not initialize. Check native authentication and configuration.', 'send_agent_start'],
  ['The previous speed setting cannot be verified safely. Open this conversation on your computer before continuing.', 'send_settings_unconfirmed'],
  ['This older conversation is stored compressed. Update Node.js on your computer to 22.15 or later, restart Clawket there, then send again.', 'send_node_outdated'],
  // Bridges before the native-lock continuation answer this even while Codex is open.
  ['Codex Desktop is unavailable. Open it on your computer to continue this conversation.', 'send_bridge_outdated'],
]);

/** Exact sentences only. Any other text, even a similar one, has an unknown outcome. */
export function sendRefusal(message: unknown): SendRefusal | undefined {
  return typeof message === 'string' ? SENTENCES.get(message) : undefined;
}

/** Validates a code received from another process or device. */
export function isSendRefusal(code: unknown): code is SendRefusal {
  return (SEND_REFUSALS as readonly unknown[]).includes(code);
}
