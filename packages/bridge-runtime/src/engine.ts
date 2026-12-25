/**
 * Everything the 4.0 engine may use of this package: it cannot import `index.ts`
 * (`scripts/ci/import-boundaries.mjs`). No published Bridge imports this file.
 */
export { OwnerLockError, SessionOwnerLock, requestSession, sessionOwner, type SessionBackend } from './session-owner.js';
export { DeliveredArtifacts } from './delivered-artifacts.js';

export { claudeDesk, claudeHolders, type ClaudeDeskEntry, type ClaudeHolder, type ClaudeHolders } from './claude-code/desktop-holder.js';
export { claudeSignInCommand, inspectClaudeInstallation, inspectClaudeSignIn, resolveClaudeExecutable } from './claude-code/executable.js';
export type { ClaudeToolRequest } from './claude-code/interactions.js';
export { ClaudeChoiceRefused, type ClaudeModelChoices } from './claude-code/model-choice.js';
export { ClaudeService, type ClaudeOptions } from './claude-code/service.js';
export { inspectCodexInstallation, resolveCodexExecutable } from './codex/executable.js';
export { CodexService, type CodexOptions } from './codex/service.js';
export type { CodexElicitation } from './codex/elicitation.js';
export type { CodexDefaults, CodexModel, CodexTurn } from './codex/projections.js';

export { hermesApiKey } from './hermes/api-key.js';
export { ensureHermesGateway, type HermesGatewayOutcome } from './hermes/gateway-start.js';
export { resolveHermesCommand, resolveHermesSourcePath } from './hermes/installation.js';
export { hermesToolResultFailed } from './hermes/tool-result.js';

export { getOpenClawMediaDir, getOpenClawStateDir, readOpenClawInfo, resolveGatewayAuth, resolveGatewayUrl } from './openclaw.js';
export { artifactDownloadUrl } from './openclaw/artifacts.js';

export { PiCatalog, type PiNativeSession } from './pi/catalog.js';
export { inspectPiInstallation, resolvePiExecutable } from './pi/executable.js';
export { piBranch, piEntries, piMessages, piText, piUsage } from './pi/history.js';
export { nativePiDirectory, piPath } from './pi/paths.js';
export { PiRpc } from './pi/rpc.js';

export { inspectDshInstallation, resolveDshExecutable } from './deepseek-harness/executable.js';
export { DshService, type DshOptions } from './deepseek-harness/service.js';
