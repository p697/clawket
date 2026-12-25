/** What the 4.0 engine uses of this package beyond `index.ts`. No published Bridge imports this file. */
export { OwnerLockError, SessionOwnerLock, requestSession, sessionOwner, type SessionBackend } from './session-owner.js';
export type { CodexElicitation } from './codex/elicitation.js';
export type { CodexDefaults, CodexModel, CodexTurn } from './codex/projections.js';
