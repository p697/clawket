import type { ModelInfo as NativeModel } from '@anthropic-ai/claude-agent-sdk';
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isFresh } from './freshness.js';

/** What a folder offers, and the model a conversation without a choice of its own starts with. */
export type FolderModels = { models: NativeModel[]; defaultModel?: string };

/** A new version or a settings change ends an entry earlier; this bounds what no file shows, such as a server-side change. */
const KEEP_MS = 12 * 60 * 60_000;
const FIRST_RETRY_MS = 15_000;
const LAST_RETRY_MS = 10 * 60_000;
const MAX_FOLDERS = 100;

type Entry = { key: string; found?: { value: FolderModels; at: number }; reading?: Promise<FolderModels>;
  failure?: { error: unknown; at: number; retryMs: number } };

function managedSettings(platform = process.platform): string {
  return platform === 'darwin' ? '/Library/Application Support/ClaudeCode'
    : platform === 'win32' ? 'C:\\Program Files\\ClaudeCode' : '/etc/claude-code';
}

/** Identity of a file as it is now, without reading it. */
async function stamp(path: string): Promise<string> {
  try { const file = await stat(path); return `${file.ino}:${file.size}:${file.mtimeMs}`; } catch { return ''; }
}

/**
 * Model choices per folder. Claude Code lists them only from a running session process, so one short-lived
 * process answers for every conversation in a folder until the executable or a settings file changes.
 */
export class ClaudeModelCatalog {
  private entries = new Map<string, Entry>();
  private queue: Promise<unknown> = Promise.resolve();

  /** `read` starts the process; it runs for one folder at a time. */
  constructor(private readonly executable: string, private readonly read: (cwd: string) => Promise<FolderModels>) {}

  async folder(cwd: string): Promise<FolderModels> {
    const key = await this.key(cwd);
    let entry = this.entries.get(cwd);
    if (entry?.key !== key) entry = { key };
    // Most recently used last, so the folder nobody opens is forgotten first.
    this.entries.delete(cwd); this.entries.set(cwd, entry);
    while (this.entries.size > MAX_FOLDERS) this.entries.delete(this.entries.keys().next().value!);
    if (entry.reading) return entry.reading;
    if (entry.found && isFresh(entry.found.at, KEEP_MS)) return entry.found.value;
    if (entry.failure && isFresh(entry.failure.at, entry.failure.retryMs)) throw entry.failure.error;
    return this.refresh(cwd, entry);
  }

  /** The choices may have changed in a way no file shows: a new sign-in, or a choice Claude Code has just refused. */
  forget(cwd?: string): void { if (cwd === undefined) this.entries.clear(); else this.entries.delete(cwd); }

  private refresh(cwd: string, entry: Entry): Promise<FolderModels> {
    const turn = this.queue.then(() => this.read(cwd));
    this.queue = turn.catch(() => {});
    entry.reading = turn.then(value => {
      entry.found = { value, at: Date.now() }; entry.failure = undefined; entry.reading = undefined;
      return value;
    }, error => {
      const retryMs = entry.failure ? Math.min(entry.failure.retryMs * 2, LAST_RETRY_MS) : FIRST_RETRY_MS;
      entry.found = undefined; entry.failure = { error, at: Date.now(), retryMs }; entry.reading = undefined;
      throw error;
    });
    return entry.reading;
  }

  /** The executable's own stamp stands for its version: an update replaces the file or its path. */
  private async key(cwd: string): Promise<string> {
    const user = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
    const files = [this.executable, join(user, 'settings.json'), join(cwd, '.claude', 'settings.json'), join(cwd, '.claude', 'settings.local.json'),
      join(managedSettings(), 'managed-settings.json'), join(managedSettings(), 'managed-settings.d')];
    return JSON.stringify([this.executable, ...await Promise.all(files.map(stamp))]);
  }
}
