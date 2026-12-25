/** Why the computer did not change, make or remove a conversation. */
export type ChangeRefusal =
  /** Something runs in it. */
  | 'change_busy'
  /** Its folder is gone. */
  | 'change_folder_gone'
  | 'change_name_taken'
  /** Not for this conversation, or no more of them. */
  | 'change_not_here';

const SENTENCES: ReadonlyMap<string, ChangeRefusal> = new Map([
  // sessions.create
  ['Project is unavailable; refresh the project list', 'change_folder_gone'],
  ['The selected Claude project no longer exists', 'change_folder_gone'],
  ['The selected folder no longer exists on the computer', 'change_folder_gone'],
  ['Wait for this task to finish before branching', 'change_busy'],
  ['Source conversation is unavailable or still running', 'change_busy'],
  ['Claude conversation limit reached', 'change_not_here'],
  ['Project session limit reached', 'change_not_here'],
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
  // models.select
  ['Stop the task before changing its model', 'change_busy'],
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
