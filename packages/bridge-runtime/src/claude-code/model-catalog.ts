import type { ModelInfo as NativeModel } from '@anthropic-ai/claude-agent-sdk';
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isFresh } from './freshness.js';

/** What a folder offers, and the model a conversation without a choice of its own starts with. */
export type FolderModels = { models: NativeModel[]; defaultModel?: string };

/** A new version or a settings change ends an entry earlier; this bounds what no file shows, such as a server-side change. */
const KEEP_MS = 12 * 60 * 60_000;
/**
 * A read that failed, or named no default model, is repeated after a pause that doubles. The pause stays short
 * because only a person opening or retrying something asks, for example after allowing access to the folder.
 */
const FIRST_RETRY_MS = 15_000;
const LAST_RETRY_MS = 2 * 60_000;
const MAX_FOLDERS = 100;

/** `last` holds a list or the error of the read that ended at `at`; it answers for `keepMs`. */
type Entry = { key: string; reading?: Promise<FolderModels>; last?: { at: number; keepMs: number; value?: FolderModels; error?: unknown } };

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
    const last = entry.last;
    if (!last || !isFresh(last.at, last.keepMs)) return this.refresh(cwd, entry);
    if (last.value) return last.value;
    throw last.error;
  }

  /** What was read last in this folder, whatever its age, without starting anything. */
  async cached(cwd: string): Promise<FolderModels | undefined> {
    const key = await this.key(cwd), entry = this.entries.get(cwd);
    return entry?.key === key ? entry.last?.value : undefined;
  }

  /** The choices may have changed in a way no file shows: a new sign-in, or a choice Claude Code has just refused. */
  forget(cwd?: string): void { if (cwd === undefined) this.entries.clear(); else this.entries.delete(cwd); }

  /** Claude Code has just started in this folder, so an earlier failure there no longer holds. */
  started(cwd: string): void { const entry = this.entries.get(cwd); if (entry?.last && !entry.last.value) entry.last = undefined; }

  private refresh(cwd: string, entry: Entry): Promise<FolderModels> {
    const turn = this.queue.then(() => this.read(cwd));
    this.queue = turn.catch(() => {});
    const ended = (result: { value?: FolderModels; error?: unknown }) => {
      const pause = entry.last && entry.last.keepMs < KEEP_MS ? Math.min(entry.last.keepMs * 2, LAST_RETRY_MS) : FIRST_RETRY_MS;
      entry.last = { ...result, at: Date.now(), keepMs: result.value?.defaultModel ? KEEP_MS : pause }; entry.reading = undefined;
    };
    entry.reading = turn.then(value => { ended({ value }); return value; }, error => { ended({ error }); throw error; });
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
