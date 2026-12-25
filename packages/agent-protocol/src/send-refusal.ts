/**
 * A message the Bridge refused before handing it to the Agent.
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
  // Codex and Pi: a run is going in this conversation.
  ['This session is busy. Stop it or send guidance.', 'send_task_running'],
  // An own model: another message is being answered, or its model is being changed.
  ['Model is busy', 'send_task_running'],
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

/**
 * A guidance or a stop the Bridge refused before it reached the Agent. Checked where it is thrown, like the
 * sentences above, and kept apart from them: they answer `chat.steer` and `chat.abort`, not `chat.send`.
 */
export const RUN_REFUSALS = [
  /** The run is over, so there is nothing left to guide or stop. */
  'run_over',
  /** Another run is going, or this one has not started yet. */
  'run_changed',
  /** The run belongs to the official app on the computer. */
  'run_in_app',
  'run_unsupported',
] as const;
export type RunRefusal = (typeof RUN_REFUSALS)[number];

const RUN_SENTENCES: ReadonlyMap<string, RunRefusal> = new Map([
  // Codex and Pi: chat.steer
  ['Task is no longer running', 'run_over'],
  // Codex: chat.abort
  ['Task changed or is still starting', 'run_changed'],
  // Pi: chat.abort
  ['Task changed', 'run_changed'],
  ['This task is running in Codex on your computer. Guide it there.', 'run_in_app'],
  ['This task is running in Codex on your computer. Stop it there.', 'run_in_app'],
  // Hermes: chat.steer
  ['This run is no longer accepting input.', 'run_over'],
  ['Current-run steering is unavailable.', 'run_unsupported'],
  ['Invalid steering request.', 'run_unsupported'],
  // Claude Code and DeepSeek Harness: chat.abort
  ['Claude run is no longer active', 'run_over'],
  ['DeepSeek Harness is no longer working on this conversation', 'run_over'],
  ['DeepSeek Harness run is no longer active', 'run_over'],
]);

/** Exact sentences only, as for `sendRefusal`: after any other text the guidance or the stop may have worked. */
export function runRefusal(message: unknown): RunRefusal | undefined {
  return typeof message === 'string' ? RUN_SENTENCES.get(message) : undefined;
}

const SETTLED_SENTENCES: ReadonlySet<string> = new Set([
  'Approval is no longer pending',
  'Approval is no longer pending.',
  'This approval is no longer pending',
  'Question is no longer pending',
  'This question is no longer pending',
  'Claude approval is no longer available',
  'Claude approval is no longer pending',
  'Claude question is no longer available',
  'Claude question is no longer pending',
]);

/** The Bridge refused an answer because its question or approval had been settled or had expired. Exact sentences only. */
export function isRequestSettled(message: unknown): boolean {
  return typeof message === 'string' && SETTLED_SENTENCES.has(message);
}
