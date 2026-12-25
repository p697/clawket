import type { ModelInfo as NativeModel, Query } from '@anthropic-ai/claude-agent-sdk';
import { ClaudeFault } from './errors.js';
import { claudeModelId, claudeModelValue } from './models.js';
import type { FolderModels } from './model-catalog.js';

/**
 * What the user chose for one conversation. An absent `effort` leaves the level alone. `null` is the model's own default,
 * which is not the same as no choice: without one Claude Code follows the user's settings.
 */
export type ClaudeChoice = { model?: string; effort?: string | null };
type Chosen = ClaudeChoice & { next?: ClaudeChoice };

/** Claude Code does not offer the choice, or its process did not take it. No message was sent and the earlier choice still holds. */
export class ClaudeChoiceRefused extends ClaudeFault {
  /** `restored`: the process that was asked uses what it used before. */
  constructor(readonly what: 'model' | 'level', readonly restored = true) {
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
 * model without a level starts with its own default, because the level was chosen for another one; where none was ever
 * chosen, Claude Code goes on deciding. A new model takes even the same level along: it may allow less than the old one.
 */
export function nextChoice(record: Chosen, asked: { model?: string; level?: string | null }): ClaudeChoice | undefined {
  if (asked.model !== undefined && claudeModelId(asked.model) !== asked.model) throw new ClaudeChoiceRefused('model');
  if (asked.level !== undefined && asked.level !== null && !isClaudeEffort(asked.level)) throw new ClaudeChoiceRefused('level');
  const had = { model: record.next?.model ?? record.model, effort: record.next?.effort === undefined ? record.effort : record.next.effort };
  const model = asked.model ?? had.model, moved = model !== record.model;
  const effort = asked.level !== undefined ? asked.level : model === had.model ? had.effort : record.effort === undefined ? undefined : null;
  const next: ClaudeChoice = { ...(moved ? { model } : {}), ...(effort !== undefined && (moved || effort !== record.effort) ? { effort } : {}) };
  return Object.keys(next).length ? next : undefined;
}

/**
 * The level the next request of this process would use. The answer also holds the user's whole configuration, which can
 * contain keys: nothing else of it is looked at or kept. The SDK has the call without declaring it.
 */
async function levelInUse(runner: Query): Promise<string | null> {
  const answer = await (runner as Query & { getSettings(): Promise<{ applied?: { effort?: unknown } } | undefined> }).getSettings();
  const effort = answer?.applied?.effort;
  return isClaudeEffort(effort) ? effort : null;
}

/**
 * Applies a choice inside a running process, or puts that process back and throws `ClaudeChoiceRefused`. Claude Code does
 * not refuse a level it will not use, such as one above a limit of the user or the organization: it quietly takes a lower
 * one, so the level is read back. An error counts as a no; the caller knows whether the process has ended instead.
 * `tell` gives it a level, `current` is the model it uses.
 */
export async function applyChoice(runner: Query, tell: (effort: string | null) => Promise<void>, models: NativeModel[], choice: ClaudeChoice, current?: string): Promise<void> {
  assertOffered(models, choice, current);
  let what: ClaudeChoiceRefused['what'] = 'level', before: string | null | undefined;
  try {
    if (choice.effort) before = await levelInUse(runner);
  } catch { throw new ClaudeChoiceRefused(what); }
  try {
    what = 'model';
    if (choice.model !== undefined) await runner.setModel(choice.model);
    what = 'level';
    if (choice.effort !== undefined) await tell(choice.effort);
    if (!choice.effort || await levelInUse(runner) === choice.effort) return;
  } catch { /* It said no. */ }
  let restored = choice.model === undefined || current !== undefined;
  try {
    if (choice.model !== undefined && current !== undefined) await runner.setModel(current);
    if (what === 'level' && before !== undefined) await tell(before);
  } catch { restored = false; }
  throw new ClaudeChoiceRefused(what, restored);
}
