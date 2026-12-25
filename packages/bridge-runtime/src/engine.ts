/**
 * Everything the 4.0 engine may use of this package: it cannot import `index.ts`
 * (`scripts/ci/import-boundaries.mjs`). No published Bridge imports this file.
 */
export { OwnerLockError, SessionOwnerLock, requestSession, sessionOwner, type SessionBackend } from './session-owner.js';

export { inspectCodexInstallation, resolveCodexExecutable } from './codex/executable.js';
export { CodexService, type CodexOptions } from './codex/service.js';
export type { CodexElicitation } from './codex/elicitation.js';
export type { CodexDefaults, CodexModel, CodexTurn } from './codex/projections.js';
