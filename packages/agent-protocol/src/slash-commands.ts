import type { Capabilities, Capability } from './capabilities';
import type { BackendKind } from './descriptors';

/** What a composer that starts with `/command` would do on one Agent. */
export type SlashCommandRoute =
  /** The Agent answers this command itself. */
  | 'command'
  /** The Agent does not read it, but the client's model sheet holds the same setting. */
  | 'setting'
  /** Neither: the Agent would only receive the characters as a message. */
  | 'unsupported'
  /** Not a command Clawket knows, so it goes out as typed. */
  | 'text';

/** Commands that change how an Agent runs, with the capability behind the model sheet's control for it. */
const SETTINGS: ReadonlyMap<string, Capability | undefined> = new Map([
  ['think', 'thinkingLevels'],
  ['thinking', 'thinkingLevels'],
  ['reasoning', 'thinkingLevels'],
  ['fast', 'fastMode'],
  ['model', 'models'],
  ['models', 'models'],
  ['elevated', undefined],
  ['verbose', undefined],
]);

/** The rest of the command menu Clawket offers for OpenClaw. */
const ACTIONS: ReadonlySet<string> = new Set([
  'status', 'compact', 'new', 'reset', 'stop', 'usage', 'context', 'session', 'agents', 'commands',
  'kill', 'steer', 'send', 'tts', 'queue', 'help', 'restart',
]);

type CommandSupport = Readonly<{
  /**
   * Commands the Agent answers itself; `slashCommands` stands for the whole menu.
   * A trailing colon also accepts the `/name:value` spelling, which not every reader does.
   */
  answers: readonly string[];
  /**
   * It also runs commands, skills or templates kept on the computer. Clawket
   * cannot know their names, so only a settings command is certain to be none.
   */
  ownNames?: true;
}>;

const SUPPORT: Readonly<Record<BackendKind, CommandSupport>> = {
  openclaw: { answers: [] },
  // The Bridge interprets these; the native run API posts anything else to the model.
  hermes: { answers: ['model', 'think', 'reasoning', 'fast', 'fast:'] },
  // App Server has no slash commands: they belong to the terminal.
  codex: { answers: [] },
  // Dispatched by the Agent SDK. An unknown name costs a model turn.
  'claude-code': { answers: ['compact', 'context', 'usage'], ownNames: true },
  pi: { answers: [], ownNames: true },
  'deepseek-harness': { answers: [], ownNames: true },
  'local-model': { answers: [] },
};

/** The command a message starts with, lower case. A path such as `/usr/bin` is not one. */
function readSlashCommand(text: string): { name: string; colon: string } | undefined {
  const [, name, colon] = /^\s*\/([a-z][a-z0-9_-]*)(?:(:)|(?=\s|$))/i.exec(text) ?? [];
  return name ? { name: name.toLowerCase(), colon: colon ?? '' } : undefined;
}

/**
 * Decides before anything is sent, so a command of another Agent never reaches
 * this one as a message. Clients send only `command` and `text`, and offer only
 * `command` and `setting`.
 */
export function slashCommandRoute(
  text: string,
  backendKind: BackendKind,
  capabilities: Capabilities,
): SlashCommandRoute {
  const command = readSlashCommand(text);
  if (!command) return 'text';
  const { name, colon } = command;
  const setting = SETTINGS.has(name);
  if (!setting && !ACTIONS.has(name)) return 'text';
  const { answers, ownNames } = SUPPORT[backendKind];
  if (capabilities.slashCommands || answers.includes(name + colon)) return 'command';
  const control = SETTINGS.get(name);
  if (control && capabilities[control]) return 'setting';
  return ownNames && !setting ? 'text' : 'unsupported';
}

/** The `/command` this Agent must not be sent, for the notice; undefined when the text may go out. */
export function unsentSlashCommand(
  text: string,
  backendKind: BackendKind,
  capabilities: Capabilities,
): string | undefined {
  const route = slashCommandRoute(text, backendKind, capabilities);
  return route === 'setting' || route === 'unsupported' ? `/${readSlashCommand(text)?.name}` : undefined;
}
