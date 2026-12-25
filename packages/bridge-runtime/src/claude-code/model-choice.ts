import type { ModelInfo as NativeModel, Query } from '@anthropic-ai/claude-agent-sdk';
import { ClaudeFault } from './errors.js';
import { claudeModelId, claudeModelValue } from './models.js';
import type { FolderModels } from './model-catalog.js';

/** What the user chose for one conversation. An absent `effort` leaves the level alone, `null` is the model's own default. */
export type ClaudeChoice = { model?: string; effort?: string | null };
type Chosen = { model?: string; effort?: string; next?: ClaudeChoice };

/** Claude Code does not offer the choice, or its process did not take it. No message was sent and the earlier choice still holds. */
export class ClaudeChoiceRefused extends ClaudeFault {
  constructor(readonly what: 'model' | 'level') {
    super(what === 'model' ? 'Unsupported Claude model' : 'Unsupported Claude thinking level');
    this.name = 'ClaudeChoiceRefused';
  }
}

/** The names Claude Code gives its levels; which of them a model takes comes from Claude Code itself. */
export const isClaudeEffort = (value: unknown): value is string => typeof value === 'string' && /^[a-z]{1,20}$/.test(value);
export const claudeLevels = (model: NativeModel): string[] => model.supportsEffort ? [...model.supportedEffortLevels ?? []] : [];

/** What Claude Code offers in a folder, and what one conversation uses. */
export interface ClaudeModelChoices {
  models: { id: string; name: string; about?: string; /** The model an alias stands for now. */ resolvedModel?: string; levels: string[] }[];
  /** What a conversation without a choice of its own starts with. */
  usual?: string;
  /** Of the conversation asked about, with a choice its next message takes along. No level: nobody chose one, so Claude Code decides. */
  now: { model?: string; level?: string };
}

/** `current` as Claude Code or the record names it; `selected` prefers the alias the user picked over others for the same model. */
export function modelChoices({ models, defaultModel }: FolderModels, current?: string, level?: string | null, selected?: string): ClaudeModelChoices {
  const usual = claudeModelValue(models, defaultModel), model = claudeModelValue(models, current, selected);
  return {
    models: models.map(row => ({ id: row.value, name: row.displayName, ...(row.description ? { about: row.description } : {}),
      ...(row.resolvedModel ? { resolvedModel: row.resolvedModel } : {}), levels: claudeLevels(row) })),
    ...(usual ? { usual } : {}), now: { ...(model ? { model } : {}), ...(level ? { level } : {}) } };
}

/** `current`: the model a choice without one is about, where it is known. */
export function assertOffered(models: NativeModel[], choice: ClaudeChoice, current?: string): void {
  const named = (id?: string) => models.find(model => model.value === id) ?? models.find(model => model.resolvedModel === id);
  if (choice.model !== undefined && !named(choice.model)) throw new ClaudeChoiceRefused('model');
  const model = named(choice.model ?? current);
  if (choice.effort && model && !claudeLevels(model).includes(choice.effort)) throw new ClaudeChoiceRefused('level');
}

/**
 * What the next message has to change, given what the conversation already uses. Undefined when that is nothing. A new
 * model without a level starts with its own default, because the level was chosen for another one.
 */
export function nextChoice(record: Chosen, asked: { model?: string; level?: string | null }): ClaudeChoice | undefined {
  if (asked.model !== undefined && claudeModelId(asked.model) !== asked.model) throw new ClaudeChoiceRefused('model');
  if (asked.level !== undefined && asked.level !== null && !isClaudeEffort(asked.level)) throw new ClaudeChoiceRefused('level');
  const had = { model: record.next?.model ?? record.model, effort: record.next?.effort === undefined ? record.effort ?? null : record.next.effort };
  const model = asked.model ?? had.model;
  const effort = asked.level !== undefined ? asked.level : model === had.model ? had.effort : null;
  const next: ClaudeChoice = { ...(model !== record.model ? { model } : {}), ...(effort !== (record.effort ?? null) ? { effort } : {}) };
  return Object.keys(next).length ? next : undefined;
}

/**
 * What the next request of this process would use. The answer also holds the user's whole configuration, which can
 * contain keys: nothing else of it is looked at or kept. The SDK has the call without declaring it.
 */
async function applied(runner: Query): Promise<{ model?: string; effort: string | null }> {
  const answer = await (runner as Query & { getSettings(): Promise<{ applied?: { model?: unknown; effort?: unknown } } | undefined> }).getSettings();
  const model = claudeModelId(answer?.applied?.model), effort = answer?.applied?.effort;
  return { ...(model ? { model } : {}), effort: isClaudeEffort(effort) ? effort : null };
}

/**
 * Applies a choice inside a running process, or leaves that process as it was and throws `ClaudeChoiceRefused`. Claude
 * Code does not refuse a level it will not use, such as one above a limit of the user or the organization: it quietly
 * takes a lower one, so the level is read back. Any other error means that the process did not answer.
 */
export async function applyChoice(runner: Query, models: NativeModel[], choice: ClaudeChoice, current?: string): Promise<void> {
  assertOffered(models, choice, current);
  const level = (effort: string | null) => runner.applyFlagSettings({ effortLevel: effort as Parameters<Query['applyFlagSettings']>[0]['effortLevel'] });
  const before = await applied(runner);
  let what: ClaudeChoiceRefused['what'] = 'model';
  try {
    if (choice.model !== undefined) await runner.setModel(choice.model);
    what = 'level';
    if (choice.effort !== undefined) await level(choice.effort);
    if (!choice.effort || (await applied(runner)).effort === choice.effort) return;
  } catch { /* It said no. Or it has ended, and then going back fails as well. */ }
  if (choice.model !== undefined) await runner.setModel(before.model);
  if (choice.effort !== undefined) await level(before.effort);
  throw new ClaudeChoiceRefused(what);
}
