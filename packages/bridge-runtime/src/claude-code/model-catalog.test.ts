import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ClaudeModelCatalog, type FolderModels } from './model-catalog.js';

const FOUND: FolderModels = { models: [{ value: 'sonnet', displayName: 'Sonnet', description: '' }], defaultModel: 'sonnet' };
let root: string, executable: string;
beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'clawket-claude-models-'))); executable = join(root, 'claude'); writeFileSync(executable, 'one');
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(root, 'config')); mkdirSync(join(root, 'config'));
  vi.useFakeTimers({ toFake: ['Date'] });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }); });

it('keeps one answer per folder and starts one process at a time', async () => {
  let running = 0, most = 0;
  const read = vi.fn(async () => { most = Math.max(most, ++running); await new Promise(resolve => setTimeout(resolve, 5)); running--; return FOUND; });
  const catalog = new ClaudeModelCatalog(executable, read);
  const folders = ['a', 'b', 'c'].map(name => join(root, name));
  await Promise.all([...folders, ...folders].map(folder => catalog.folder(folder)));
  expect(read.mock.calls.flat()).toEqual(expect.arrayContaining(folders)); expect(read).toHaveBeenCalledTimes(3); expect(most).toBe(1);
});
it.each([
  ['the executable is replaced', () => writeFileSync(executable, 'newer version')],
  ['the user settings change', () => writeFileSync(join(root, 'config', 'settings.json'), '{}')],
  ['the folder’s local settings change', () => { mkdirSync(join(root, '.claude')); writeFileSync(join(root, '.claude', 'settings.local.json'), '{}'); }],
] as const)('reads again when %s', async (_case, change) => {
  const read = vi.fn(async () => FOUND), catalog = new ClaudeModelCatalog(executable, read);
  await catalog.folder(root); await catalog.folder(root); expect(read).toHaveBeenCalledTimes(1);
  change(); await catalog.folder(root); await catalog.folder(root); expect(read).toHaveBeenCalledTimes(2);
});
it('waits longer after each failure, never caches one as an answer, and starts over when a file changes', async () => {
  const read = vi.fn(async (): Promise<FolderModels> => { throw new Error('not now'); }), catalog = new ClaudeModelCatalog(executable, read);
  const ask = () => expect(catalog.folder(root)).rejects.toThrow('not now');
  await ask();
  for (const wait of [15, 30, 60, 120, 240, 480, 600, 600]) {
    const calls = read.mock.calls.length;
    vi.setSystemTime(Date.now() + wait * 1_000 - 1); await ask(); expect(read).toHaveBeenCalledTimes(calls);
    vi.setSystemTime(Date.now() + 1); await ask(); expect(read).toHaveBeenCalledTimes(calls + 1);
  }
  const calls = read.mock.calls.length; utimesSync(executable, 1, 1);
  read.mockResolvedValue(FOUND); expect(await catalog.folder(root)).toBe(FOUND); expect(read).toHaveBeenCalledTimes(calls + 1);
});
it('forgets on request, also while a read is under way', async () => {
  const answers: Array<(value: FolderModels) => void> = [];
  const read = vi.fn(() => new Promise<FolderModels>(resolve => { answers.push(resolve); })), catalog = new ClaudeModelCatalog(executable, read);
  const old = catalog.folder(root); await vi.waitFor(() => expect(answers).toHaveLength(1));
  catalog.forget(root); answers[0]({ models: [] }); expect((await old).models).toHaveLength(0);
  const next = catalog.folder(root); await vi.waitFor(() => expect(answers).toHaveLength(2)); answers[1](FOUND);
  expect(await next).toBe(FOUND); expect(await catalog.folder(root)).toBe(FOUND);
});
