import { readdir, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { lastVisiblePreview } from '../session-preview.js';
import { piBranch, piEntries, piMessages } from './history.js';
import { nativePiRoots, piPath } from './paths.js';

const MAX_SESSIONS = 500;
const MAX_BYTES = 128 * 1024 * 1024;

export interface PiNativeSession {
  /** Pi's own session ID. */
  id: string;
  path: string;
  cwd: string;
  /** The name the user gave it, else its first message. Empty before one. */
  title: string;
  preview?: string;
  lastActivityAt: number | null;
  /** Its last turn has no final reply: it is running somewhere, or was cut off. */
  turnOpen: boolean;
  model?: { provider: string; model: string };
  thinkingLevel?: string;
  /** Equal stamps: the file has not changed. */
  stamp: string;
}

/**
 * All native Pi sessions of this computer, whatever their project. `PiService`
 * lists one project and works on private copies; the 4.0 engine shows and
 * continues the native ones. Read-only: files are never opened by Pi, migrated or changed.
 */
export class PiCatalog {
  readonly agentDirectory: string;
  private known = new Map<string, PiNativeSession>();

  constructor(private readonly env: NodeJS.ProcessEnv = process.env) {
    this.agentDirectory = piPath(env.PI_CODING_AGENT_DIR ?? join(homedir(), '.pi', 'agent'), homedir());
  }

  /** The 500 newest, newest first. Reads only files that changed since the last call. */
  async list(): Promise<PiNativeSession[]> {
    const files = (await Promise.all(nativePiRoots(this.agentDirectory, this.env).map(root => sessionFiles(root, true)))).flat()
      .sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, MAX_SESSIONS);
    const known = new Map<string, PiNativeSession>(), listed = new Map<string, PiNativeSession>();
    for (const { path, stamp } of files) {
      if (known.has(path)) continue;
      const previous = this.known.get(path);
      // A file that cannot be read right now does not take back a conversation that is already known.
      const session = previous?.stamp === stamp ? previous : await readSession(path, stamp).catch(() => previous);
      if (!session) continue;
      known.set(path, session);
      if (!listed.has(session.id)) listed.set(session.id, session);
    }
    this.known = known;
    return [...listed.values()];
  }
}

/** Pi keeps one directory per project, or puts all sessions into a configured one. */
async function sessionFiles(directory: string, nested: boolean): Promise<Array<{ path: string; stamp: string; mtimeMs: number }>> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
  return (await Promise.all(entries.map(async entry => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return nested ? sessionFiles(path, false) : [];
    if (!entry.isFile() || !entry.name.endsWith('.jsonl')) return [];
    const info = await stat(path).catch(() => undefined);
    return info && info.size <= MAX_BYTES ? [{ path, stamp: `${info.size}:${info.mtimeMs}`, mtimeMs: info.mtimeMs }] : [];
  }))).flat();
}

async function readSession(path: string, stamp: string): Promise<PiNativeSession> {
  const entries = piEntries(await readFile(path, 'utf8')), header = entries[0];
  if (typeof header.id !== 'string' || !header.id || typeof header.cwd !== 'string' || !isAbsolute(header.cwd)) throw new Error('Unsupported Pi session');
  const branch = piBranch(entries), messages = piMessages(branch);
  const last = lastVisiblePreview(messages);
  const newest = (type: string, rows = branch) => rows.filter(entry => entry.type === type).at(-1);
  const model = newest('model_change'), level = newest('thinking_level_change')?.thinkingLevel;
  // Other roles are notes of extensions or commands the user ran; they neither begin nor end a turn.
  const ending = branch.filter(entry => entry.type === 'message' && ['user', 'assistant', 'toolResult'].includes(entry.message?.role)).at(-1)?.message;
  return {
    id: header.id, path, cwd: header.cwd, stamp,
    title: newest('session_info', entries)?.name || messages.find(message => message.role === 'user')?.text.slice(0, 100) || '',
    ...(last ? { preview: last.preview } : {}),
    lastActivityAt: last?.lastActivityAt ?? null,
    turnOpen: !!ending && !(ending.role === 'assistant' && ending.stopReason !== 'toolUse'),
    ...(typeof model?.provider === 'string' && typeof model.modelId === 'string' ? { model: { provider: model.provider, model: model.modelId } } : {}),
    ...(typeof level === 'string' ? { thinkingLevel: level } : {}),
  };
}
