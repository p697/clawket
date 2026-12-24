import type { ModelInfo, ModelSelectionState, ThinkingLevel } from '@clawket/agent-protocol';
import { DshFault } from './errors.js';
import type { AcpConfigOption } from './acp.js';
import type { DshSignIn } from './sign-in.js';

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

const BY_KEY = 'deepseek-official';
const BY_ACCOUNT = 'deepseek-account';

/**
 * DeepSeek routes whose turns are certain to fail for lack of a credential. ACP
 * always lists the current model, even on a route without one, but lists more
 * than one model only after dsh resolved that route's credential (a custom
 * `apiKeyEnv`, for example). `current` says the options were read under this
 * sign-in. Providers the user configured are never judged.
 */
function blockedProviders(options: readonly AcpConfigOption[] | undefined, signIn: DshSignIn, current: boolean): Set<string> {
  const choices = dshModelChoices(options);
  return new Set([[BY_KEY, signIn.key] as const, [BY_ACCOUNT, signIn.account] as const].flatMap(([provider, present]) =>
    present || current && choices.filter(choice => choice.provider === provider).length > 1 ? [] : [provider]));
}

/** The same model on the other DeepSeek route, else that route's first one. Never another provider. */
function substitute(options: readonly AcpConfigOption[] | undefined, blocked: ReadonlySet<string>, model: string): DshModelChoice | undefined {
  const choices = [BY_ACCOUNT, BY_KEY].filter(provider => !blocked.has(provider)).flatMap(provider => dshModelChoices(options).filter(choice => choice.provider === provider));
  return choices.find(choice => choice.model === model) ?? choices[0];
}

/** Options without the routes that cannot answer; a current model on one of them becomes its substitute. */
export function dshUsableOptions(options: readonly AcpConfigOption[], signIn: DshSignIn, current: boolean): AcpConfigOption[] {
  const blocked = blockedProviders(options, signIn, current);
  if (!blocked.size) return [...options];
  const allowed = (value: unknown) => !blocked.has(parseValue(value)?.provider ?? '');
  return options.map(option => {
    if (option.id !== 'model') return option;
    const selected = parseValue(option.currentValue);
    return { ...option,
      currentValue: selected && blocked.has(selected.provider) ? substitute(options, blocked, selected.model)?.value : option.currentValue,
      options: (option.options ?? []).flatMap(group => {
        if (!group.options) return allowed(group.value) ? [group] : [];
        const leaves = group.options.filter(leaf => allowed(leaf.value));
        return leaves.length ? [{ ...group, options: leaves }] : [];
      }) };
  });
}

/**
 * The value to select before a turn, or `undefined` to leave the conversation as
 * it is. `wanted` was chosen before the conversation existed. With no usable
 * DeepSeek route nothing is changed, so dsh itself reports the missing sign-in.
 */
export function dshModelForTurn(options: readonly AcpConfigOption[], signIn: DshSignIn, current: boolean, wanted?: { model: string; provider?: string }): string | undefined {
  const blocked = blockedProviders(options, signIn, current);
  const selected = parseValue(options.find(option => option.id === 'model')?.currentValue);
  const target = wanted ?? selected;
  if (!target) return undefined;
  let value: string | undefined;
  if (target.provider && blocked.has(target.provider)) value = substitute(options, blocked, target.model)?.value;
  else if (wanted) {
    const choices = dshModelChoices(options).filter(choice => choice.model === wanted.model && (!wanted.provider || choice.provider === wanted.provider));
    if (!choices.length) throw new DshFault('This DeepSeek Harness model is not available on the computer');
    value = (choices.find(choice => !blocked.has(choice.provider)) ?? substitute(options, blocked, wanted.model))?.value;
  }
  return value === options.find(option => option.id === 'model')?.currentValue ? undefined : value;
}

/** What a closed conversation on `model` would use; its history does not always name the provider. */
export function dshUsableModel(options: readonly AcpConfigOption[], signIn: DshSignIn, current: boolean, model: string, provider?: string): { model: string; provider?: string } {
  const blocked = blockedProviders(options, signIn, current);
  const providers = provider ? [provider] : dshModelChoices(options).filter(choice => choice.model === model).map(choice => choice.provider);
  const next = providers.length && providers.every(item => blocked.has(item)) ? substitute(options, blocked, model) : undefined;
  return next ? { model: next.model, provider: next.provider } : { model, ...(provider ? { provider } : {}) };
}

export function dshModelValue(options: readonly AcpConfigOption[] | undefined, model: string, provider?: string): string {
  const match = dshModelChoices(options).find(choice => choice.model === model && (!provider || choice.provider === provider));
  if (!match) throw new DshFault('This DeepSeek Harness model is not available on the computer');
  return match.value;
}

/** `chosen` is what the user picked for this conversation; it wins over the options' current values. */
export function dshSelection(options: readonly AcpConfigOption[] | undefined, chosen?: { model?: string; provider?: string; effort?: string }): ModelSelectionState {
  const choices = dshModelChoices(options);
  const current = chosen?.model ? { model: chosen.model, provider: chosen.provider ?? choices.find(choice => choice.model === chosen.model)?.provider ?? '' } : dshCurrentModel(options);
  const effort = dshEffortLevels(options);
  const level = chosen?.effort && LEVELS.has(chosen.effort) ? chosen.effort as ThinkingLevel : effort.current;
  const models: ModelInfo[] = choices.map((choice, index) => ({ id: choice.model, name: choice.name, provider: choice.provider, sortOrder: index,
    ...(effort.levels.length ? { reasoning: true, reasoningLevels: effort.levels } : {}) }));
  return { currentModel: current?.model ?? '', currentProvider: current?.provider ?? '', currentBaseUrl: '', models,
    ...(level ? { thinkingLevel: level } : {}), ...(effort.levels.length ? { thinkingLevels: effort.levels } : {}) };
}
