import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type {
  ModelSelectionState, ProfileDefaults, ProfileDocument, ProfileInstruction, ProfileMcp, ProfilePlugin, ProfileProject, ProfileSkill, ProfileSkills, ProfileUsage,
} from '@clawket/agent-protocol';
import type { DshCatalog } from './catalog.js';
import { DshFault } from './errors.js';
import type { DshStore } from './store.js';

const MAX_DOCUMENT = 256 * 1024;
const USAGE_DAYS = 30;
const USAGE_MAX_SESSIONS = 300;
/** Bundles every desktop profile ships with; only what the user added is a plugin. */
const BUILT_IN_BUNDLES: ReadonlySet<string> = new Set(['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@deepseek-ai/dsh-desktop-app']);
const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

export interface DshProfileOptions {
  home: string;
  catalog: DshCatalog;
  store: DshStore;
  selection(): ModelSelectionState;
  /** What a stored default runs on under the current sign-in. */
  usableModel(model: string, provider?: string): string;
  defaultProject(): string;
  agentsHome?: string;
}

/** Front matter fields dsh reads from SKILL.md: a small, flat subset of YAML. */
export function skillFrontMatter(text: string): { name?: string; description?: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!match) return {};
  try {
    const value = parseYaml(match[1], { strict: false, logLevel: 'silent' }) as unknown;
    if (!object(value)) return {};
    return { ...(typeof value.name === 'string' ? { name: value.name.trim().slice(0, 200) } : {}),
      ...(typeof value.description === 'string' ? { description: value.description.trim().slice(0, 2_000) } : {}) };
  } catch { return {}; }
}

/** The nearest ancestor holding `.git`, as dsh resolves a project's skills and instructions. */
export async function projectRoot(cwd: string): Promise<string> {
  let current = cwd;
  for (;;) {
    try { await stat(join(current, '.git')); return current; } catch { /* keep walking */ }
    const parent = dirname(current);
    if (parent === current) return cwd;
    current = parent;
  }
}

export function localDate(ms: number): string {
  const date = new Date(ms);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/**
 * The profile page for DeepSeek Harness. Everything here is read from the
 * computer's own files; the only writes are instruction documents the user
 * edits and the Bridge's defaults for conversations started on the phone.
 */
export class DshProfile {
  private documents = new Map<string, { path: string; name: string; scope: 'project' | 'user' }>();
  private skillPaths = new Map<string, string>();
  private readonly agentsHome: string;

  constructor(private readonly options: DshProfileOptions) {
    this.agentsHome = options.agentsHome ?? process.env.DSH_AGENTS_HOME ?? join(homedir(), '.agents');
  }

  projectIdFor(cwd: string | undefined): string {
    const path = cwd ?? this.options.defaultProject();
    return this.options.catalog.listProjects().find(project => project.path === path)?.id ?? '';
  }

  private async project(projectId: string): Promise<string | undefined> {
    if (!projectId) return undefined;
    try { return this.options.catalog.project(projectId).path; }
    catch { await this.projects(); return this.options.catalog.project(projectId).path; }
  }

  async projects(): Promise<ProfileProject[]> {
    await this.options.catalog.discover().catch(() => undefined);
    const workspaces = await this.options.catalog.workspacePaths();
    for (const path of [this.options.defaultProject(), ...workspaces.paths]) await this.options.catalog.addProject(path).catch(() => undefined);
    return this.options.catalog.listProjects().map(project => ({ id: project.id, name: project.name, available: project.available }));
  }

  private version(): string {
    const defaults = this.options.store.defaults;
    return sha(JSON.stringify([defaults.model, defaults.provider, defaults.effort])).slice(0, 16);
  }

  async defaults(): Promise<ProfileDefaults> {
    const selection = this.options.selection();
    const levels = (selection.thinkingLevels ?? []) as string[];
    const stored = this.options.store.defaults;
    return {
      model: stored.model && this.options.usableModel(stored.model, stored.provider ?? undefined), thinking: stored.effort, version: this.version(), editable: true,
      models: selection.models.map(model => ({ id: model.id, name: model.name, isDefault: model.id === selection.currentModel && !stored.model,
        levels, ...(selection.thinkingLevel ? { defaultLevel: selection.thinkingLevel } : {}) })),
    };
  }

  async setDefaults(input: { model: string | null; thinking: string | null; version: string }): Promise<ProfileDefaults> {
    if (!input || typeof input !== 'object' || input.version !== this.version()) throw new DshFault('These defaults changed on another device. Reload and try again.');
    const selection = this.options.selection();
    const model = input.model === null ? null : selection.models.find(row => row.id === input.model);
    if (input.model !== null && !model) throw new DshFault('This DeepSeek Harness model is not available on the computer');
    if (input.thinking !== null && !(selection.thinkingLevels ?? []).includes(input.thinking as never)) throw new DshFault('Unsupported thinking level');
    const before = { ...this.options.store.defaults };
    this.options.store.defaults = { model: model ? model.id : null, provider: model ? model.provider : null, effort: input.thinking };
    try { this.options.store.save(); } catch (error) { this.options.store.defaults = before; throw error; }
    return this.defaults();
  }

  /** Token totals from native logs: by day for the last 30 days, and the lifetime sum from dsh's own projection. */
  async usage(): Promise<ProfileUsage> {
    const { entries } = await this.options.catalog.discover();
    let lifetime = 0;
    for (const entry of entries) if (entry.tokens) lifetime += entry.tokens.input + entry.tokens.output + entry.tokens.cacheRead + entry.tokens.cacheWrite;
    const since = Date.now() - USAGE_DAYS * 86_400_000;
    const daily = new Map<string, number>();
    for (const entry of entries.filter(row => row.mtimeMs >= since).slice(0, USAGE_MAX_SESSIONS)) {
      let summary;
      try { summary = (await this.options.catalog.log(entry.id)).summary; } catch { continue; }
      for (const turn of summary.usage) {
        if (turn.time < since) continue;
        const day = localDate(turn.time);
        daily.set(day, (daily.get(day) ?? 0) + turn.input + turn.output + turn.cacheRead + turn.cacheWrite);
      }
    }
    return { plan: null, quotas: [], lifetimeTokens: entries.some(entry => entry.tokens) ? lifetime : null,
      daily: [...daily].sort(([a], [b]) => a.localeCompare(b)).map(([date, tokens]) => ({ date, tokens })) };
  }

  private skillRoots(root: string | undefined): Array<{ dir: string; scope: 'project' | 'user' }> {
    return [
      ...(root ? [{ dir: join(root, '.dsh', 'skills'), scope: 'project' as const }, { dir: join(root, '.agents', 'skills'), scope: 'project' as const }] : []),
      { dir: join(this.options.home, 'skills'), scope: 'user' }, { dir: join(this.agentsHome, 'skills'), scope: 'user' },
    ];
  }

  /** Same roots and precedence as dsh-skill-filesystem; a name found earlier shadows later ones. */
  async skills(projectId: string, _forceReload = false): Promise<ProfileSkills> {
    const cwd = await this.project(projectId);
    const root = cwd ? await projectRoot(cwd) : undefined;
    const skills: ProfileSkill[] = [];
    const names = new Set<string>();
    let errorCount = 0;
    for (const { dir, scope } of this.skillRoots(root)) {
      let items: string[];
      try { items = (await readdir(dir)).sort(); } catch { continue; }
      for (const item of items) {
        if (item.startsWith('.')) continue;
        let file = join(dir, item, 'SKILL.md');
        try { if (!(await stat(file)).isFile()) throw new Error(); }
        catch {
          if (!item.endsWith('.md')) continue;
          file = join(dir, item);
        }
        let text: string;
        try {
          const info = await stat(file);
          if (!info.isFile() || info.size > MAX_DOCUMENT) { errorCount++; continue; }
          text = await readFile(file, 'utf8');
        } catch { errorCount++; continue; }
        const meta = skillFrontMatter(text);
        const name = meta.name || item.replace(/\.md$/, '');
        if (names.has(name)) continue;
        names.add(name);
        const id = sha(file).slice(0, 32);
        this.skillPaths.set(id, file);
        this.documents.set(`skill:${id}`, { path: file, name: `${name}/SKILL.md`, scope });
        skills.push({ id, name, description: meta.description ?? '', scope, enabled: true, editable: false });
      }
    }
    return { skills, errorCount };
  }

  async instructions(projectId: string): Promise<ProfileInstruction[]> {
    const cwd = await this.project(projectId);
    const root = cwd ? await projectRoot(cwd) : undefined;
    const rows: Array<{ path: string; scope: 'project' | 'user' }> = [
      ...(root ? [{ path: join(root, 'AGENTS.md'), scope: 'project' as const }, { path: join(root, 'CLAUDE.md'), scope: 'project' as const }] : []),
      { path: join(this.options.home, 'AGENTS.md'), scope: 'user' }, { path: join(this.agentsHome, 'AGENTS.md'), scope: 'user' },
    ];
    return rows.flatMap(({ path, scope }) => {
      // CLAUDE.md is offered only where it already exists; AGENTS.md can be created.
      const exists = existsSync(path);
      if (!exists && basename(path) === 'CLAUDE.md') return [];
      const id = `doc:${sha(path).slice(0, 32)}`;
      this.documents.set(id, { path, name: scope === 'user' ? `${path.startsWith(this.options.home) ? 'DeepSeek Harness' : '.agents'} · AGENTS.md` : basename(path), scope });
      return [{ id, name: this.documents.get(id)!.name, exists, scope }];
    });
  }

  async document(id: string): Promise<ProfileDocument> {
    const document = this.documents.get(id);
    if (!document) throw new DshFault('Unknown document. Reload the profile.');
    let content = '';
    let missing = false;
    try {
      const info = await stat(document.path);
      if (!info.isFile()) throw new DshFault('This document is not a file');
      if (info.size > MAX_DOCUMENT) throw new DshFault('This document is too large to edit on the phone');
      content = await readFile(document.path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error instanceof DshFault ? error : new DshFault('This document could not be read');
      missing = true;
    }
    return { id, name: document.name, content, version: sha(content), editable: id.startsWith('doc:'), missing, size: Buffer.byteLength(content) };
  }

  async saveDocument(input: { id: string; content: string; version: string }): Promise<ProfileDocument> {
    const document = this.documents.get(input?.id);
    if (!document || !input.id.startsWith('doc:')) throw new DshFault('This document cannot be edited here');
    if (typeof input.content !== 'string' || Buffer.byteLength(input.content) > MAX_DOCUMENT) throw new DshFault('This document is too large');
    const current = await this.document(input.id);
    if (current.version !== input.version) throw new DshFault('This document changed on the computer. Reload and try again.');
    if (!existsSync(dirname(document.path)) || !statSync(dirname(document.path)).isDirectory()) throw new DshFault('The folder for this document no longer exists');
    if (existsSync(document.path) && lstatSync(document.path).isSymbolicLink()) throw new DshFault('Linked documents are edited on the computer');
    const temporary = join(dirname(document.path), `.${basename(document.path)}.${randomUUID()}.clawket`);
    try { await writeFile(temporary, input.content, { flag: 'wx', mode: 0o644 }); renameSync(temporary, document.path); }
    finally { if (existsSync(temporary)) unlinkSync(temporary); }
    return this.document(input.id);
  }

  private async desktopPatch(): Promise<unknown[]> {
    try {
      const value = parseYaml(await readFile(join(this.options.home, 'profiles', 'desktop', 'cordis.patch.yml'), 'utf8'), { strict: false, logLevel: 'silent' }) as unknown;
      return Array.isArray(value) ? value : [];
    } catch { return []; }
  }

  /** MCP servers configured in the desktop app's settings. Listing never starts or contacts them. */
  async mcp(): Promise<ProfileMcp[]> {
    const rows = await this.desktopPatch();
    const servers = new Map<string, Record<string, unknown>>();
    for (const row of rows) {
      if (!object(row) || row.id !== 'mcp' || !object(row.config) || !object(row.config.servers)) continue;
      for (const [name, server] of Object.entries(row.config.servers)) if (object(server)) servers.set(name, server);
    }
    return [...servers].filter(([, server]) => server.enabled !== false).map(([name, server]) => ({
      name: name.slice(0, 200),
      auth: JSON.stringify([server.env, server.headers]).includes('${credential:') ? 'authenticated' : 'unsupported',
      toolsAvailable: false, tools: [],
    }));
  }

  /** Bundles the user installed into the desktop app; built-in bundles are not plugins. */
  async plugins(_projectId: string): Promise<ProfilePlugin[]> {
    const profile = join(this.options.home, 'profiles', 'desktop');
    let manifest: Record<string, unknown>;
    try { manifest = JSON.parse(await readFile(join(profile, 'package.json'), 'utf8')) as Record<string, unknown>; } catch { return []; }
    const dependencies = object(manifest.dependencies) ? Object.keys(manifest.dependencies) : [];
    const dsh = object(manifest.dsh) && object(manifest.dsh.profile) ? manifest.dsh.profile : {};
    const bundles = Array.isArray(dsh.bundles) ? dsh.bundles.filter((name): name is string => typeof name === 'string') : [];
    const disabled = new Set<string>();
    for (const row of await this.desktopPatch()) if (object(row) && row.disabled === true && typeof row.name === 'string') disabled.add(row.name);
    const names = [...new Set([...bundles.filter(name => !BUILT_IN_BUNDLES.has(name)), ...dependencies])];
    const plugins: ProfilePlugin[] = [];
    for (const name of names.slice(0, 200)) {
      let description = '';
      try {
        const pkg = JSON.parse(await readFile(join(profile, 'node_modules', name, 'package.json'), 'utf8')) as Record<string, unknown>;
        if (typeof pkg.description === 'string') description = pkg.description.slice(0, 500);
      } catch { /* not installed yet */ }
      plugins.push({ id: sha(name).slice(0, 32), name, description, enabled: bundles.includes(name) && !disabled.has(name) });
    }
    return plugins;
  }
}
