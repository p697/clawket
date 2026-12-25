/** Why the computer did not change, make or remove a conversation. */
export type ChangeRefusal =
  /** Something runs in it. */
  | 'change_busy'
  /** Its folder is gone. */
  | 'change_folder_gone'
  | 'change_name_taken'
  /** There is no room for another one. */
  | 'change_full'
  /** The model or the level is not offered, or not any more. */
  | 'change_choice_gone'
  /** Not for this conversation. */
  | 'change_not_here';

const SENTENCES: ReadonlyMap<string, ChangeRefusal> = new Map([
  // sessions.create
  ['Project is unavailable; refresh the project list', 'change_folder_gone'],
  ['The selected Claude project no longer exists', 'change_folder_gone'],
  ['The selected folder no longer exists on the computer', 'change_folder_gone'],
  ['Wait for this task to finish before branching', 'change_busy'],
  ['Source conversation is unavailable or still running', 'change_busy'],
  ['Claude conversation limit reached', 'change_full'],
  // A released Codex Bridge says this of a copy after it has made it.
  ['Project session limit reached', 'change_full'],
  ['Native session is no longer available', 'change_not_here'],
  // sessions.rename, sessions.archive, sessions.reset, sessions.delete
  ['Wait for this task to finish', 'change_busy'],
  ['Wait for this task to finish before archiving', 'change_busy'],
  ['Stop the task and wait for it to finish first', 'change_busy'],
  ['Stop the Claude task before changing this conversation', 'change_busy'],
  ['Stop the task before changing this session', 'change_busy'],
  ['Choose an existing conversation to archive or restore', 'change_not_here'],
  ['Keep at least one project session', 'change_not_here'],
  ['Native conversation metadata is read-only', 'change_not_here'],
  ['Native conversation titles are managed in Claude', 'change_not_here'],
  ['Native conversations cannot be reset or deleted here', 'change_not_here'],
  ['Conversations that exist on the computer are managed in DeepSeek Harness', 'change_not_here'],
  // models.select, models.thinking, models.fast
  ['Stop the task before changing its model', 'change_busy'],
  ['Wait for this task to finish before changing its settings', 'change_busy'],
  ['Wait for Claude to finish before changing models', 'change_busy'],
  ['Wait for DeepSeek Harness to finish before changing models', 'change_busy'],
  ['Wait for the current operation before switching models', 'change_busy'],
  ['Choose an available model for this session', 'change_choice_gone'],
  ['Unsupported Claude model', 'change_choice_gone'],
  ['This DeepSeek Harness model is not available on the computer', 'change_choice_gone'],
  ['Unknown configured model', 'change_choice_gone'],
  ['Configured model is unavailable', 'change_choice_gone'],
  ['This model does not support that reasoning level', 'change_choice_gone'],
  ['This provider does not advertise a supported Fast mode', 'change_not_here'],
  ['This model does not offer the requested speed', 'change_not_here'],
  ['This model does not offer Fast mode', 'change_not_here'],
]);

/** OpenClaw names the taken name after this. */
const NAME_TAKEN = /^label already in use: /;

/**
 * Like `sendRefusal`: each of these is thrown before anything is changed. After any other text, a lost connection
 * or a time-out the change may have been made.
 */
export function changeRefusal(message: unknown): ChangeRefusal | undefined {
  if (typeof message !== 'string') return undefined;
  return SENTENCES.get(message) ?? (NAME_TAKEN.test(message) ? 'change_name_taken' : undefined);
}
