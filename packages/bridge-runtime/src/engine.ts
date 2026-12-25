/**
 * Everything the 4.0 engine may use of this package: it cannot import `index.ts`
 * (`scripts/ci/import-boundaries.mjs`). No published Bridge imports this file.
 */
export { OwnerLockError, SessionOwnerLock, requestSession, sessionOwner, type SessionBackend } from './session-owner.js';

export { claudeDesk, claudeHolders, type ClaudeDeskEntry, type ClaudeHolder, type ClaudeHolders } from './claude-code/desktop-holder.js';
export { claudeSignInCommand, inspectClaudeInstallation, inspectClaudeSignIn, resolveClaudeExecutable } from './claude-code/executable.js';
export type { ClaudeToolRequest } from './claude-code/interactions.js';
export { ClaudeChoiceRefused, type ClaudeModelChoices } from './claude-code/model-choice.js';
export { ClaudeService, type ClaudeOptions } from './claude-code/service.js';
