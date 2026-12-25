import { AdapterError, type ModelSelectionState, type ThinkingLevel } from '@clawket/agent-protocol';

/**
 * Some Bridges apply the thinking level with the next message rather than through
 * a settings call, so a choice made in the model sheet waits here for that send.
 */
export class ChosenThinking {
  private readonly levels = new Map<string, ThinkingLevel>();

  choose(sessionKey: string, level: ThinkingLevel, selection: ModelSelectionState): ModelSelectionState {
    if (!accepts(selection, level)) throw new AdapterError('unsupported', 'This model does not offer that thinking level.');
    this.levels.set(sessionKey, level);
    return { ...selection, thinkingLevel: level };
  }

  /** The selection as the next message will use it. */
  shown<T extends ModelSelectionState>(sessionKey: string | null | undefined, selection: T): T {
    const level = sessionKey ? this.levels.get(sessionKey) : undefined;
    return level && accepts(selection, level) ? { ...selection, thinkingLevel: level } : selection;
  }

  forPrompt(sessionKey: string, requested?: string): { thinkingLevel?: string } {
    const thinkingLevel = requested ?? this.levels.get(sessionKey);
    return thinkingLevel ? { thinkingLevel } : {};
  }

  forget(sessionKey: string): void { this.levels.delete(sessionKey); }
}

const accepts = (selection: ModelSelectionState, level: ThinkingLevel) =>
  !selection.thinkingLevels?.length || selection.thinkingLevels.includes(level);
