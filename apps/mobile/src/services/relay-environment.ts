import { canonicalizeOfficialRelayUrl, officialRelayEndpoints, resolveOfficialRelayService } from '../../../../packages/bridge-core/src/official-relay';
export const OFFICIAL_CLAUDE_CODE_REGISTRY_URL = officialRelayEndpoints('claude-code', 'production').registryUrl;
export const OFFICIAL_CLAUDE_CODE_PREVIEW_REGISTRY_URL = officialRelayEndpoints('claude-code', 'preview').registryUrl;
export const OFFICIAL_CODEX_REGISTRY_URL = officialRelayEndpoints('codex', 'production').registryUrl;
export const OFFICIAL_CODEX_PREVIEW_REGISTRY_URL = officialRelayEndpoints('codex', 'preview').registryUrl;
export const OFFICIAL_DEEPSEEK_HARNESS_REGISTRY_URL = officialRelayEndpoints('deepseek-harness', 'production').registryUrl;
export const OFFICIAL_DEEPSEEK_HARNESS_PREVIEW_REGISTRY_URL = officialRelayEndpoints('deepseek-harness', 'preview').registryUrl;
import type { RelayServiceEnvironment } from '../types';

export const OFFICIAL_PRODUCTION_REGISTRY_URL = officialRelayEndpoints('openclaw', 'production').registryUrl;
export const OFFICIAL_PREVIEW_REGISTRY_URL = officialRelayEndpoints('openclaw', 'preview').registryUrl;
export const OFFICIAL_HERMES_PRODUCTION_REGISTRY_URL = officialRelayEndpoints('hermes', 'production').registryUrl;
export const OFFICIAL_HERMES_PREVIEW_REGISTRY_URL = officialRelayEndpoints('hermes', 'preview').registryUrl;
export const OFFICIAL_PI_PREVIEW_REGISTRY_URL = officialRelayEndpoints('pi', 'preview').registryUrl;
export const OFFICIAL_PI_REGISTRY_URL = officialRelayEndpoints('pi', 'production').registryUrl;
export const OFFICIAL_LOCAL_MODEL_PREVIEW_REGISTRY_URL = officialRelayEndpoints('local-model', 'production').registryUrl;

export type RelayEnvironmentSelectionIssue =
  | 'preview_requires_debug_mode'
  | 'official_environment_mismatch';

export function resolveOfficialRelayEnvironment(serverUrl?: string): RelayServiceEnvironment | null {
  const origin = normalizeOrigin(serverUrl);
  if (!origin) return null;
  if (OFFICIAL_PREVIEW_REGISTRY_ORIGINS.has(origin)) return 'preview';
  if (OFFICIAL_PRODUCTION_REGISTRY_ORIGINS.has(origin)) return 'production';
  return null;
}

/** The Agent an official Registry pairs. Each has its own, so an invitation's address names it. */
export function resolvePairingServerBackend(serverUrl: string) {
  return resolveOfficialRelayService(serverUrl)?.backend;
}

export function assessRelayEnvironmentSelection(input: {
  serverUrl?: string;
  selectedEnvironment: RelayServiceEnvironment;
  debugMode: boolean;
}): RelayEnvironmentSelectionIssue | null {
  if (isEnvironmentIndependentRegistry(input.serverUrl)) return null;
  const qrEnvironment = resolveOfficialRelayEnvironment(input.serverUrl);
  if (qrEnvironment === 'preview' && !input.debugMode) {
    return 'preview_requires_debug_mode';
  }
  const effectiveEnvironment = input.debugMode ? input.selectedEnvironment : 'production';
  if (qrEnvironment && qrEnvironment !== effectiveEnvironment) {
    return 'official_environment_mismatch';
  }
  return null;
}

/**
 * Local model ships one set of dedicated Registry / Relay Workers (hosted on the
 * Preview account) and no Production twin, so the owner decision of 2026-09-19
 * offers it in every app environment: its origin stays an official pairing
 * server, but the Debug Mode and selected-environment checks that isolate the
 * OpenClaw and Hermes Preview services never apply to it.
 */
export function isEnvironmentIndependentRegistry(serverUrl?: string): boolean {
  const origin = normalizeOrigin(serverUrl);
  return origin !== null && ENVIRONMENT_INDEPENDENT_REGISTRY_ORIGINS.has(origin);
}

export function getRelayPairCommand(environment: RelayServiceEnvironment): string {
  return environment === 'preview' ? 'clawket pair --preview' : 'clawket pair';
}

export function getOfficialRelayRegistryUrl(environment: RelayServiceEnvironment): string {
  return environment === 'preview' ? OFFICIAL_PREVIEW_REGISTRY_URL : OFFICIAL_PRODUCTION_REGISTRY_URL;
}

export function getOfficialHermesRegistryUrl(environment: RelayServiceEnvironment): string {
  return environment === 'preview'
    ? OFFICIAL_HERMES_PREVIEW_REGISTRY_URL
    : OFFICIAL_HERMES_PRODUCTION_REGISTRY_URL;
}

const OFFICIAL_PREVIEW_REGISTRY_ORIGINS = new Set([
  normalizeOrigin(OFFICIAL_PI_PREVIEW_REGISTRY_URL),
  normalizeOrigin(OFFICIAL_CLAUDE_CODE_PREVIEW_REGISTRY_URL),
  normalizeOrigin(OFFICIAL_CODEX_PREVIEW_REGISTRY_URL),
  normalizeOrigin(OFFICIAL_DEEPSEEK_HARNESS_PREVIEW_REGISTRY_URL),
  normalizeOrigin(OFFICIAL_LOCAL_MODEL_PREVIEW_REGISTRY_URL),
  normalizeOrigin(OFFICIAL_PREVIEW_REGISTRY_URL),
  normalizeOrigin(OFFICIAL_HERMES_PREVIEW_REGISTRY_URL),
]);

const ENVIRONMENT_INDEPENDENT_REGISTRY_ORIGINS = new Set([
  normalizeOrigin(OFFICIAL_PI_REGISTRY_URL),
  normalizeOrigin(OFFICIAL_LOCAL_MODEL_PREVIEW_REGISTRY_URL),
]);

const OFFICIAL_PRODUCTION_REGISTRY_ORIGINS = new Set([
  normalizeOrigin(OFFICIAL_CLAUDE_CODE_REGISTRY_URL),
  normalizeOrigin(OFFICIAL_CODEX_REGISTRY_URL),
  normalizeOrigin(OFFICIAL_DEEPSEEK_HARNESS_REGISTRY_URL),
  normalizeOrigin(OFFICIAL_PI_REGISTRY_URL),
  normalizeOrigin(OFFICIAL_PRODUCTION_REGISTRY_URL),
  normalizeOrigin(OFFICIAL_HERMES_PRODUCTION_REGISTRY_URL),
]);

function normalizeOrigin(value?: string): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  try {
    return new URL(canonicalizeOfficialRelayUrl(trimmed)).origin.toLowerCase();
  } catch {
    return null;
  }
}
