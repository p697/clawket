import { appendFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { PiCatalog } from './catalog.js';

let root: string, agent: string, clock: number;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'pi-catalog-')); agent = join(root, 'agent'); clock = 1_000; });
afterEach(() => rmSync(root, { recursive: true, force: true }));

const PROJECT = process.platform === 'win32' ? 'C:\\example\\alpha' : '/example/alpha';
type Row = Record<string, unknown>;
const say = (id: string, parentId: string | null, role: string, text: string, more: Row = {}): Row =>
  ({ type: 'message', id, parentId, message: { role, content: [{ type: 'text', text }], timestamp: 1_700_000_000_000 + ++clock, ...more } });
/** Writes a session file; later calls are newer. */
function session(path: string, header: Row, rows: Row[], tail = ''): string {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, [{ type: 'session', version: 3, timestamp: '2026-10-01T00:00:00.000Z', cwd: PROJECT, ...header }, ...rows].map(row => JSON.stringify(row)).join('\n') + '\n' + tail);
  utimesSync(path, ++clock, clock);
  return path;
}
const inProject = (folder: string, name: string) => join(agent, 'sessions', `--${folder}--`, `${name}.jsonl`);

it('lists the sessions of every project, newest first, as their current branch shows them', async () => {
  session(inProject('alpha', 'one'), { id: 'one' }, [
    say('a', null, 'user', 'First question'), say('b', 'a', 'assistant', 'Abandoned', { stopReason: 'stop' }),
    { type: 'model_change', id: 'c', parentId: 'a', provider: 'sample', modelId: 'large' }, { type: 'thinking_level_change', id: 'd', parentId: 'c', thinkingLevel: 'high' },
    say('e', 'd', 'assistant', 'Kept answer', { stopReason: 'stop' }), { type: 'message', id: 'f', parentId: 'e', message: { role: 'bashExecution', command: 'ls' } },
  ]);
  const other = join(root, 'beta');
  session(inProject('beta', 'two'), { id: 'two', cwd: other }, [
    say('a', null, 'user', 'Long question'), { type: 'session_info', id: 'b', parentId: 'a', name: 'Named' }, say('c', 'b', 'assistant', '', { stopReason: 'toolUse' }),
  ]);
  const sessions = await new PiCatalog({ PI_CODING_AGENT_DIR: agent }).list();
  expect(sessions).toEqual([
    { id: 'two', path: inProject('beta', 'two'), cwd: other, title: 'Named', preview: 'Long question', lastActivityAt: expect.any(Number), turnOpen: true, stamp: expect.any(String) },
    { id: 'one', path: inProject('alpha', 'one'), cwd: PROJECT, title: 'First question', preview: 'Kept answer', lastActivityAt: expect.any(Number), turnOpen: false,
      model: { provider: 'sample', model: 'large' }, thinkingLevel: 'high', stamp: expect.any(String) },
  ]);
});

it('keeps a conversation while its last line is being written and reads it again once it changed', async () => {
  const path = session(inProject('alpha', 'one'), { id: 'one' }, [say('a', null, 'user', 'Question')], '{"type":"message","id":"b","par');
  const catalog = new PiCatalog({ PI_CODING_AGENT_DIR: agent });
  const [first] = await catalog.list();
  expect(first).toMatchObject({ title: 'Question', turnOpen: true });
  expect((await catalog.list())[0]).toBe(first);

  appendFileSync(path, 'entId":"a","message":{"role":"assistant","content":"Answer","stopReason":"stop"}}\n');
  const [second] = await catalog.list();
  expect(second).toMatchObject({ preview: 'Answer', turnOpen: false });
  expect(second.stamp).not.toBe(first.stamp);

  // Damage in the middle would show a wrong branch: the last good state stays.
  appendFileSync(path, 'broken\n{"type":"label","id":"c","parentId":"b"}\n');
  expect(await catalog.list()).toEqual([second]);
  rmSync(path);
  expect(await catalog.list()).toEqual([]);
});

it('refuses other format versions, foreign files and links, and shows one conversation once', async () => {
  const good = session(inProject('alpha', 'copy'), { id: 'one' }, [say('a', null, 'user', 'Older copy')]);
  session(inProject('alpha', 'old'), { id: 'old', version: 2 }, [say('a', null, 'user', 'Old format')]);
  session(inProject('alpha', 'relative'), { id: 'relative', cwd: 'alpha' }, [say('a', null, 'user', 'No folder')]);
  session(join(agent, 'sessions', '--alpha--', 'deeper', 'deep.jsonl'), { id: 'deep' }, [say('a', null, 'user', 'Too deep')]);
  writeFileSync(inProject('alpha', 'other'), '{"kind":"something else"}\n');
  writeFileSync(join(agent, 'sessions', '--alpha--', 'notes.txt'), 'text');
  if (process.platform !== 'win32') symlinkSync(good, inProject('alpha', 'link'));
  session(inProject('beta', 'one'), { id: 'one' }, [say('a', null, 'user', 'Newer copy')]);
  expect((await new PiCatalog({ PI_CODING_AGENT_DIR: agent }).list()).map(row => row.title)).toEqual(['Newer copy']);
});

it('also looks in the directory the environment or the settings name for every project', async () => {
  session(inProject('alpha', 'one'), { id: 'one' }, [say('a', null, 'user', 'Default place')]);
  session(join(root, 'configured', 'two.jsonl'), { id: 'two' }, [say('a', null, 'user', 'Configured place')]);
  session(join(root, 'environment', 'three.jsonl'), { id: 'three' }, [say('a', null, 'user', 'Environment place')]);
  const titles = async (env: NodeJS.ProcessEnv = {}) => (await new PiCatalog({ PI_CODING_AGENT_DIR: agent, ...env }).list()).map(row => row.title);
  writeFileSync(join(agent, 'settings.json'), JSON.stringify({ sessionDir: join(root, 'configured') }));
  expect(await titles()).toEqual(['Configured place', 'Default place']);
  expect(await titles({ PI_CODING_AGENT_SESSION_DIR: join(root, 'environment') })).toEqual(['Environment place', 'Default place']);
  // Relative to each project's own folder, so there is no single place to look in.
  writeFileSync(join(agent, 'settings.json'), JSON.stringify({ sessionDir: 'history' }));
  expect(await titles()).toEqual(['Default place']);
});

it('uses the default agent directory and finds nothing where Pi never ran', async () => {
  const catalog = new PiCatalog({});
  expect(catalog.agentDirectory).toBe(join(homedir(), '.pi', 'agent'));
  expect(await catalog.list()).toEqual([]);
});
