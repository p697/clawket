import { createHash } from 'node:crypto';
import { open, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { basename, isAbsolute, join, resolve } from 'node:path';
import type { ProjectDescriptor } from '@clawket/agent-protocol';
import { DshFault } from './errors.js';
import { dshSummary, parseDshLog, type DshLog, type DshSummary } from './log.js';
import { decodeZstd, zstdFrames } from './zstd.js';

const MAX_SESSIONS = 2_000;
const MAX_LOG_BYTES = 256 * 1024 * 1024;
const LOG_NAME = /^session(?:\.v(\d+))?\.jsonl(\.zstd)?$/;

export interface DshNativeEntry {
  id: string;
  cwd: string;
  path: string;
  version: number;
  createdAt: number;
  mtimeMs: number;
  size: number;
  /** From the projection cache; may lag the log by a few seconds. */
  title?: string;
  model?: string;
  tokens?: { input: number; output: number; cacheRead: number; cacheWrite: number };
}

export function dshOpaqueId(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 32);
}
async function canonical(path: string): Promise<string> {
  try { return await realpath(path); } catch { return resolve(path); }
}
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** The numerically highest canonical generation in one session directory (dsh selects the same). */
export function newestGeneration(names: readonly string[]): { name: string; version: number } | undefined {
  let best: { name: string; version: number; compressed: boolean } | undefined;
  for (const name of names) {
    const match = LOG_NAME.exec(name);
    if (!match) continue;
    const version = match[1] === undefined ? 0 : Number(match[1]);
    const compressed = !!match[2];
    if (!best || version > best.version || version === best.version && compressed && !best.compressed) best = { name, version, compressed };
  }
  return best && { name: best.name, version: best.version };
}

/** Read-only view of `$DSH_HOME`. It never writes native files. */
export class DshCatalog {
  private entries = new Map<string, DshNativeEntry>();
  private headers = new Map<string, { stamp: string; header: { id: string; cwd: string; createdAt: number; version: number; depth: number } | null }>();
  private logs = new Map<string, { stamp: string; log: DshLog; summary: DshSummary }>();
  private projects = new Map<string, ProjectDescriptor>();
  private workspaceTitles = new Map<string, string>();
  private refresh?: Promise<{ entries: DshNativeEntry[]; truncated: boolean }>;

  constructor(readonly home: string, private readonly helperNode?: string) {
    if (!isAbsolute(home)) throw new DshFault('DeepSeek Harness home must be an absolute directory');
  }

  get sessionsRoot(): string { return join(this.home, 'sessions'); }

  async addProject(path: string): Promise<ProjectDescriptor> {
    if (!isAbsolute(path)) throw new DshFault('Invalid DeepSeek Harness project');
    const canonicalPath = await canonical(path);
    const id = dshOpaqueId(canonicalPath);
    let available = false;
    try { available = (await stat(canonicalPath)).isDirectory(); } catch { /* History of a moved folder stays visible. */ }
    const project = { id, name: this.workspaceTitles.get(canonicalPath) || basename(canonicalPath) || canonicalPath, path: canonicalPath, available };
    this.projects.set(id, project);
    return project;
  }
  listProjects(): ProjectDescriptor[] { return [...this.projects.values()].sort((a, b) => a.name.localeCompare(b.name)); }
  project(id: string): ProjectDescriptor {
    const project = this.projects.get(id);
    if (!project) throw new DshFault('Unknown DeepSeek Harness project');
    return project;
  }
  entry(id: string): DshNativeEntry {
    const entry = this.entries.get(id);
    if (!entry) throw new DshFault('Unknown DeepSeek Harness conversation');
    return entry;
  }
  has(id: string): boolean { return this.entries.has(id); }
  cachedSummary(id: string): DshSummary | undefined {
    const entry = this.entries.get(id);
    const cached = entry && this.logs.get(entry.path);
    return cached && cached.stamp === `${entry.mtimeMs}:${entry.size}` ? cached.summary : undefined;
  }

  /** Workspace titles are presentation only; reading never changes the desktop's sidebar. */
  private async readWorkspaces(): Promise<void> {
    try {
      const value = JSON.parse(await readFile(join(this.home, 'storages', 'workspace.json'), 'utf8')) as unknown;
      const rows = object(value) && object(value.tables) && object(value.tables.workspaces) ? value.tables.workspaces : {};
      this.workspaceTitles.clear();
      for (const row of Object.values(rows)) {
        if (object(row) && typeof row.path === 'string' && typeof row.title === 'string' && row.title.trim()) {
          this.workspaceTitles.set(await canonical(row.path), row.title.trim().slice(0, 120));
        }
      }
    } catch { /* No desktop workspaces yet. */ }
  }
  async workspacePaths(): Promise<{ paths: string[]; defaultPath?: string }> {
    try {
      const value = JSON.parse(await readFile(join(this.home, 'storages', 'workspace.json'), 'utf8')) as unknown;
      if (!object(value) || !object(value.tables) || !object(value.tables.workspaces)) return { paths: [] };
      const rows = value.tables.workspaces;
      const paths = Object.values(rows).flatMap(row => object(row) && typeof row.path === 'string' ? [row.path] : []);
      const defaultId = object(value.global) && typeof value.global.defaultWorkspaceId === 'string' ? value.global.defaultWorkspaceId : undefined;
      const def = defaultId && object(rows[defaultId]) && typeof rows[defaultId].path === 'string' ? rows[defaultId].path as string : undefined;
      return { paths, ...(def ? { defaultPath: def } : {}) };
    } catch { return { paths: [] }; }
  }

  private async header(path: string, stamp: string) {
    const cached = this.headers.get(path);
    if (cached?.stamp === stamp) return cached.header;
    let header: { id: string; cwd: string; createdAt: number; version: number; depth: number } | null = null;
    try {
      // The header is the first frame (or line); never read a whole log just to list it.
      const handle = await open(path, 'r');
      let buffer: Buffer;
      try {
        const chunk = Buffer.alloc(256 * 1024);
        const { bytesRead } = await handle.read(chunk, 0, chunk.length, 0);
        buffer = chunk.subarray(0, bytesRead);
      } finally { await handle.close(); }
      let text: string;
      if (path.endsWith('.zstd')) {
        const first = zstdFrames(buffer).frames[0];
        text = first ? (await decodeZstd(first, this.helperNode)).text : '';
      } else text = buffer.subarray(0, 64 * 1024).toString('utf8');
      const line = text.split('\n').find(row => row.trim());
      const value = line ? JSON.parse(line) as Record<string, unknown> : undefined;
      if (value?.type === 'session' && typeof value.id === 'string' && typeof value.cwd === 'string' && typeof value.version === 'number') {
        header = { id: value.id, cwd: value.cwd, version: value.version,
          createdAt: typeof value.createdAt === 'number' ? value.createdAt : 0,
          depth: typeof value.delegationDepth === 'number' ? value.delegationDepth : 0 };
      }
    } catch { header = null; }
    this.headers.set(path, { stamp, header });
    return header;
  }

  private async projection(id: string): Promise<Pick<DshNativeEntry, 'title' | 'model' | 'tokens'>> {
    try {
      const value = JSON.parse(await readFile(join(this.home, 'storages', 'session_projcache', 'sessions', `${id}.json`), 'utf8')) as unknown;
      const rows = object(value) && object(value.record) && object(value.record.rows) ? value.record.rows : {};
      const val = (key: string) => object(rows[key]) ? rows[key].val : undefined;
      const title = val('title'), selection = val('modelSelection'), usage = val('tokenUsage');
      const last = object(selection) && object(selection.lastUsed) ? selection.lastUsed : undefined;
      const totals = object(usage) && object(usage.totals) ? usage.totals : undefined;
      const n = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
      return {
        ...(typeof title === 'string' && title.trim() ? { title: title.trim().slice(0, 300) } : {}),
        ...(last && typeof last.model === 'string' ? { model: last.model } : {}),
        ...(totals ? { tokens: { input: n(totals.uncachedInputTokens), output: n(totals.outputTokens), cacheRead: n(totals.cacheReadTokens), cacheWrite: n(totals.cacheWriteTokens) } } : {}),
      };
    } catch { return {}; }
  }

  /** Every root conversation under the native home, newest first. */
  discover(): Promise<{ entries: DshNativeEntry[]; truncated: boolean }> {
    this.refresh ??= this.scan().finally(() => { this.refresh = undefined; });
    return this.refresh;
  }

  private async scan(): Promise<{ entries: DshNativeEntry[]; truncated: boolean }> {
    await this.readWorkspaces();
    const found: DshNativeEntry[] = [];
    let projectDirs: string[] = [];
    try { projectDirs = await readdir(this.sessionsRoot); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new DshFault('DeepSeek Harness history could not be read'); }
    let truncated = false;
    for (const projectDir of projectDirs) {
      let sessionDirs: string[];
      try { sessionDirs = await readdir(join(this.sessionsRoot, projectDir)); } catch { continue; }
      for (const sessionDir of sessionDirs) {
        if (found.length >= MAX_SESSIONS) { truncated = true; break; }
        const dir = join(this.sessionsRoot, projectDir, sessionDir);
        let names: string[];
        try { names = await readdir(dir); } catch { continue; }
        const newest = newestGeneration(names);
        if (!newest) continue;
        const path = join(dir, newest.name);
        let info;
        try { info = await stat(path); } catch { continue; }
        if (!info.isFile() || info.size > MAX_LOG_BYTES) continue;
        const header = await this.header(path, `${info.mtimeMs}:${info.size}`);
        if (!header || header.depth > 0) continue;
        found.push({ id: header.id, cwd: header.cwd, path, version: header.version, createdAt: header.createdAt,
          mtimeMs: info.mtimeMs, size: info.size, ...await this.projection(header.id) });
      }
    }
    found.sort((a, b) => b.mtimeMs - a.mtimeMs);
    this.entries = new Map(found.map(entry => [entry.id, entry]));
    for (const entry of found) if (isAbsolute(entry.cwd)) await this.addProject(entry.cwd);
    return { entries: found, truncated };
  }

  /** Re-reads one conversation's log when it changed on disk. */
  async log(id: string): Promise<{ log: DshLog; summary: DshSummary; entry: DshNativeEntry }> {
    let entry = this.entries.get(id);
    if (!entry) { await this.discover(); entry = this.entry(id); }
    let info;
    try { info = await stat(entry.path); }
    catch {
      // A newer generation may have replaced the file.
      await this.discover();
      entry = this.entry(id);
      info = await stat(entry.path);
    }
    if (info.mtimeMs !== entry.mtimeMs || info.size !== entry.size) {
      entry = { ...entry, mtimeMs: info.mtimeMs, size: info.size, ...await this.projection(id) };
      this.entries.set(id, entry);
    }
    const stamp = `${info.mtimeMs}:${info.size}`;
    const cached = this.logs.get(entry.path);
    if (cached?.stamp === stamp) return { ...cached, entry };
    if (info.size > MAX_LOG_BYTES) throw new DshFault('This DeepSeek Harness conversation is too large for the phone. Open it on your computer.');
    const buffer = await readFile(entry.path);
    const decoded = entry.path.endsWith('.zstd') ? await decodeZstd(buffer, this.helperNode) : { text: buffer.toString('utf8'), truncated: false };
    const log = parseDshLog(decoded.text, decoded.truncated);
    if (log.header.id !== id) throw new DshFault('DeepSeek Harness conversation log does not match its directory');
    const value = { stamp, log, summary: dshSummary(log.events) };
    this.logs.set(entry.path, value);
    if (this.logs.size > 64) this.logs.delete(this.logs.keys().next().value!);
    return { ...value, entry };
  }
}
