import type { ModelInfo, ModelSelectionState, ThinkingLevel } from '@clawket/agent-protocol';
import { DshFault } from './errors.js';
import type { AcpConfigOption } from './acp.js';

const LEVELS: ReadonlySet<string> = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);

export interface DshModelChoice { value: string; provider: string; model: string; name: string; description?: string }

/** ACP model values are opaque JSON `[provider, model]` pairs; only that exact shape is read. */
function parseValue(value: unknown): { provider: string; model: string } | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const pair = JSON.parse(value) as unknown;
    if (Array.isArray(pair) && pair.length === 2 && typeof pair[0] === 'string' && typeof pair[1] === 'string' && pair[0] && pair[1]) return { provider: pair[0], model: pair[1] };
  } catch { /* not a pair */ }
  return undefined;
}

export function dshModelChoices(options: readonly AcpConfigOption[] | undefined): DshModelChoice[] {
  const row = options?.find(option => option.id === 'model');
  const choices: DshModelChoice[] = [];
  for (const group of row?.options ?? []) {
    const leaves = group.options ?? (group.value ? [{ value: group.value, name: group.name, description: group.description }] : []);
    for (const leaf of leaves) {
      const pair = parseValue(leaf.value);
      if (pair) choices.push({ value: leaf.value!, ...pair, name: leaf.name || pair.model, ...(leaf.description ? { description: leaf.description } : {}) });
    }
  }
  return choices;
}

export function dshEffortLevels(options: readonly AcpConfigOption[] | undefined): { current?: ThinkingLevel; levels: ThinkingLevel[] } {
  const row = options?.find(option => option.id === 'reasoning_effort');
  const levels = (row?.options ?? []).flatMap(option => typeof option.value === 'string' && LEVELS.has(option.value) ? [option.value as ThinkingLevel] : []);
  const current = typeof row?.currentValue === 'string' && LEVELS.has(row.currentValue) ? row.currentValue as ThinkingLevel : undefined;
  return { ...(current ? { current } : {}), levels };
}

export function dshCurrentModel(options: readonly AcpConfigOption[] | undefined): { provider: string; model: string } | undefined {
  return parseValue(options?.find(option => option.id === 'model')?.currentValue);
}

export function dshModelValue(options: readonly AcpConfigOption[] | undefined, model: string, provider?: string): string {
  const match = dshModelChoices(options).find(choice => choice.model === model && (!provider || choice.provider === provider));
  if (!match) throw new DshFault('This DeepSeek Harness model is not available on the computer');
  return match.value;
}

export function dshSelection(options: readonly AcpConfigOption[] | undefined, fallback?: { model?: string; provider?: string; effort?: string }): ModelSelectionState {
  const choices = dshModelChoices(options);
  const current = dshCurrentModel(options) ?? (fallback?.model ? { model: fallback.model, provider: fallback.provider ?? '' } : undefined);
  const effort = dshEffortLevels(options);
  const level = effort.current ?? (fallback?.effort && LEVELS.has(fallback.effort) ? fallback.effort as ThinkingLevel : undefined);
  const models: ModelInfo[] = choices.map((choice, index) => ({ id: choice.model, name: choice.name, provider: choice.provider, sortOrder: index,
    ...(effort.levels.length ? { reasoning: true, reasoningLevels: effort.levels } : {}) }));
  return { currentModel: current?.model ?? '', currentProvider: current?.provider ?? '', currentBaseUrl: '', models,
    ...(level ? { thinkingLevel: level } : {}), ...(effort.levels.length ? { thinkingLevels: effort.levels } : {}) };
}
