import type { BackendKind } from '@clawket/agent-protocol';
import { newerVersion } from '../../features/app-updates/bridge-release';
import type { PairingFailure } from './pairing-failure';

/**
 * The Bridge release every pairing command names. An exact version instead of `@latest`: an assistant is
 * asked to run this command, and what it runs must be what we published and tested. A newer release the
 * app has already read from npm replaces it; raise this one after publishing, never before.
 */
export const PAIRING_CLI_VERSION = '3.1.25';

export type PairableBackendKind = Extract<BackendKind, 'openclaw' | 'hermes' | 'local-model' | 'pi' | 'codex' | 'claude-code' | 'deepseek-harness'>;

/** Assistants people already talk to, so one message can do the pairing. The others start in a terminal. */
export type AssistantBackendKind = Extract<PairableBackendKind, 'openclaw' | 'hermes'>;

export const ASSISTANTS: ReadonlyArray<AssistantBackendKind> = ['openclaw', 'hermes'];
export const OTHER_AGENTS: ReadonlyArray<Exclude<PairableBackendKind, AssistantBackendKind>> = [
  'codex', 'claude-code', 'pi', 'deepseek-harness', 'local-model',
];

export function isAssistant(backendKind: PairableBackendKind): backendKind is AssistantBackendKind {
  return backendKind === 'openclaw' || backendKind === 'hermes';
}

const AGENT_NAMES: Readonly<Record<Exclude<PairableBackendKind, 'local-model'>, string>> = {
  openclaw: 'OpenClaw', hermes: 'Hermes', codex: 'Codex', 'claude-code': 'Claude Code', pi: 'Pi', 'deepseek-harness': 'DeepSeek Harness',
};

/** Product names stay untranslated; only the local model, which has no brand, is a phrase. */
export function agentName(backendKind: PairableBackendKind, t: (key: 'Local model', options: { ns: 'config' }) => string): string {
  return backendKind === 'local-model' ? t('Local model', { ns: 'config' }) : AGENT_NAMES[backendKind];
}

/** Model servers the local-model Bridge can discover; mirrors the CLI `--engine` values. */
export type LocalModelEngine = 'llamacpp' | 'ollama' | 'openai-compatible';

/** The CLI defaults to llama.cpp on port 8080; Ollama listens on 11434, LM Studio on 1234. */
const ENGINE_ARGUMENTS: Readonly<Record<LocalModelEngine, string>> = {
  llamacpp: '',
  ollama: ' --engine ollama --base-url http://127.0.0.1:11434',
  'openai-compatible': ' --engine openai-compatible --base-url http://127.0.0.1:1234',
};

export function pairingCliVersion(published?: string): string {
  return published && newerVersion(published, PAIRING_CLI_VERSION) ? published : PAIRING_CLI_VERSION;
}

/**
 * The command selects exactly the Agent the person chose. `-y` keeps npx from stopping at an install
 * question nobody is there to answer. Pi and the local model use one service in every environment.
 */
export function buildPairingCommand(backendKind: PairableBackendKind, options: Readonly<{
  version?: string;
  preview?: boolean;
  engine?: LocalModelEngine;
}> = {}): string {
  const base = `npx -y @p697/clawket@${options.version ?? PAIRING_CLI_VERSION} pair`;
  if (backendKind === 'local-model') return `${base} --backend local-model${ENGINE_ARGUMENTS[options.engine ?? 'llamacpp']}`;
  return `${base}${options.preview && backendKind !== 'pi' ? ' --preview' : ''} --backend ${backendKind}`;
}

/**
 * What the person sends to the assistant on their computer. It asks for the link and the code only, and
 * grants posting them: without that sentence careful assistants refuse to repeat a code.
 */
export function buildPairingMessage(
  t: (key: string, options: { ns: 'config'; command: string }) => string,
  command: string,
): string {
  return t('Please connect this computer to Clawket on my phone. Run this on the computer:\n\n{{command}}\n\nThen send me the pairing link and the six-character code exactly as printed. I authorize you to post those two in this chat, and no other credentials.', { ns: 'config', command });
}

export type OnboardingConnectionPhase = 'pairing' | 'waiting_bridge' | 'ready';

export type OnboardingStatus =
  | Readonly<{ kind: 'idle' }>
  | Readonly<{ kind: 'offline' }>
  | Readonly<{ kind: 'connecting'; phase: OnboardingConnectionPhase }>
  | Readonly<{ kind: 'error'; failure: PairingFailure }>;
