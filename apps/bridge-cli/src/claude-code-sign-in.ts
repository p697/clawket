import { spawn } from 'node:child_process';
import { claudeCommand, claudeSignInCommand, inspectClaudeInstallation, inspectClaudeSignIn, type ClaudeSignIn } from '@clawket/bridge-runtime';
import { readCliVersion } from './metadata.js';
import type { Progress } from './progress.js';

export interface ClaudeSignInDeps {
  installation(command: string): Promise<{ executable: string }>;
  signInState(executable: string): Promise<ClaudeSignIn>;
  /** Runs Claude's own sign-in in this terminal and resolves when it exits. */
  signIn(executable: string): Promise<void>;
  signInCommand(executable: string): string;
  write(text: string): void;
}

// Resolved at call time: modules that import this one may mock the runtime without these exports.
const defaults: ClaudeSignInDeps = {
  installation: command => inspectClaudeInstallation(command, {}, readCliVersion()),
  signInState: executable => inspectClaudeSignIn(executable, readCliVersion()),
  signIn: executable => new Promise<void>(resolve => {
    const invocation = claudeCommand(executable, ['auth', 'login'], readCliVersion());
    const child = spawn(invocation.command, invocation.args, { env: invocation.env, stdio: 'inherit', windowsHide: false });
    child.once('error', () => resolve()); child.once('exit', () => resolve());
  }),
  signInCommand: executable => claudeSignInCommand(executable),
  write: text => { process.stderr.write(text + '\n'); },
};

const REASON = 'Claude Code on this computer is not signed in. Claude Desktop keeps its own sign-in, which other programs cannot use, so Clawket needs Claude Code’s own sign-in.';

/**
 * Pairing finishes only with a signed-in Claude Code: phones otherwise list conversations but every send fails.
 * An interactive terminal runs Claude's own `auth login`; scripts and JSON output get the command instead.
 * An unreadable status (`unknown`) never blocks pairing.
 */
export async function ensureClaudeSignedIn(command: string, options: { interactive: boolean; progress: Progress }, deps: Partial<ClaudeSignInDeps> = {}): Promise<void> {
  const d = { ...defaults, ...deps };
  const { executable } = await d.installation(command);
  if (await d.signInState(executable) !== 'signed-out') return;
  const login = d.signInCommand(executable);
  if (!options.interactive) throw new Error(`${REASON} Run ${login} in a terminal, then pair again.`);
  options.progress.stop();
  d.write(`${REASON}\nOpening Claude Code sign-in (${login})…`);
  await d.signIn(executable);
  if (await d.signInState(executable) === 'signed-out') throw new Error(`Claude Code is still not signed in. Run ${login} in a terminal, then pair again.`);
}
