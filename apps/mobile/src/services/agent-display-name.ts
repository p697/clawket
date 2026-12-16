import type { AgentInfo } from '../types/agent';

function isPlaceholderAssistantName(value?: string): boolean {
  return value?.trim().toLowerCase() === 'assistant';
}

function readValidAgentName(value?: string): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed || isPlaceholderAssistantName(trimmed)) {
    return undefined;
  }
  return trimmed;
}

// A shared conversation may show the configured name without exposing an ID.
export function configuredAgentName(agent?: Pick<AgentInfo, 'name' | 'identity'>): string | undefined {
  return readValidAgentName(agent?.identity?.name) ?? readValidAgentName(agent?.name);
}

export function resolveAgentDisplayName(agent?: AgentInfo): string | undefined {
  return configuredAgentName(agent) || agent?.id?.trim() || undefined;
}

