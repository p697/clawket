import { describe, expect, it, vi } from 'vitest';
import { ensureClaudeSignedIn } from './claude-code-sign-in.js';

vi.mock('@clawket/bridge-runtime', () => ({
  claudeCommand: vi.fn(), claudeSignInCommand: vi.fn(), inspectClaudeInstallation: vi.fn(), inspectClaudeSignIn: vi.fn(),
}));

function deps(states: Array<'signed-in' | 'signed-out' | 'unknown'>) {
  const queue = [...states];
  return {
    installation: vi.fn(async () => ({ executable: '/desktop/claude' })),
    signInState: vi.fn(async () => queue.shift() ?? 'unknown'),
    signIn: vi.fn(async () => {}),
    signInCommand: vi.fn(() => 'claude auth login'),
    write: vi.fn(),
  };
}
const progress = () => ({ update: vi.fn(), succeed: vi.fn(), fail: vi.fn(), stop: vi.fn() });

describe('Claude Code pairing sign-in', () => {
  it.each(['signed-in', 'unknown'] as const)('pairs without prompting when sign-in is %s', async state => {
    const d = deps([state]);
    await ensureClaudeSignedIn('claude', { interactive: true, progress: progress() }, d);
    expect(d.signIn).not.toHaveBeenCalled();
    expect(d.installation).toHaveBeenCalledWith('claude');
  });

  it('runs Claude Code sign-in in an interactive terminal and continues once it succeeds', async () => {
    const d = deps(['signed-out', 'signed-in']), p = progress();
    await ensureClaudeSignedIn('claude', { interactive: true, progress: p }, d);
    expect(p.stop).toHaveBeenCalled();
    expect(d.write.mock.calls[0][0]).toContain('Claude Desktop keeps its own sign-in');
    expect(d.signIn).toHaveBeenCalledWith('/desktop/claude');
  });

  it('fails with the command when sign-in is still missing afterwards', async () => {
    const d = deps(['signed-out', 'signed-out']);
    await expect(ensureClaudeSignedIn('claude', { interactive: true, progress: progress() }, d))
      .rejects.toThrow('Claude Code is still not signed in. Run claude auth login in a terminal, then pair again.');
  });

  it('names the command instead of prompting when the terminal is not interactive', async () => {
    const d = deps(['signed-out']);
    await expect(ensureClaudeSignedIn('claude', { interactive: false, progress: progress() }, d))
      .rejects.toThrow(/not signed in\. Claude Desktop keeps its own sign-in.*Run claude auth login in a terminal, then pair again\./);
    expect(d.signIn).not.toHaveBeenCalled();
  });
});
