import type { NativeSessionOrigin } from '@clawket/agent-protocol';

/**
 * Codex records the client that started a thread as `originator` ("Codex Desktop", "codex_cli_rs",
 * "codex_vscode", "openclaw", "clawket", ...). Its `source` field reads "vscode" for Desktop threads, so it
 * cannot tell them apart. Clawket's own threads and unknown values carry no label.
 */
export function codexNativeOrigin(originator: unknown): NativeSessionOrigin | undefined {
  if (typeof originator !== 'string' || originator.length > 100) return undefined;
  const value = originator.trim().toLowerCase();
  if (value === 'codex desktop' || value === 'codex_desktop') return 'desktop';
  if (/^codex[_-](?:cli|tui|exec)/.test(value)) return 'cli';
  if (/^codex[_-](?:vscode|jetbrains|ide)/.test(value)) return 'ide';
  if (value === 'openclaw') return 'openclaw';
  return undefined;
}

/** Claude Code writes the starting client into each transcript entry as `entrypoint`; the first one is where it began. */
export function claudeNativeOrigin(entrypoint: unknown): NativeSessionOrigin | undefined {
  if (typeof entrypoint !== 'string' || entrypoint.length > 100) return undefined;
  if (entrypoint === 'claude-desktop') return 'desktop';
  if (entrypoint === 'cli') return 'cli';
  if (/^claude-(?:vscode|jetbrains|ide)/.test(entrypoint)) return 'ide';
  return undefined;
}
