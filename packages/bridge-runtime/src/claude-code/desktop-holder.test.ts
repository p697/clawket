import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { processStartTimes } from '../process-start.js';
import { claudeDesk, claudeHolders } from './desktop-holder.js';

let root = '';
const children: ChildProcess[] = [];
/** A process of this test's own; nothing here looks at a program of the user. */
function running(): number { const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }); children.push(child); return child.pid!; }
async function ended(): Promise<number> {
  const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
  await new Promise(resolve => child.once('exit', resolve)); return child.pid!;
}
const words = (at: number) => { const [week, day, month, year, clock] = new Date(at).toUTCString().replace(',', '').split(' '); return `${week} ${month} ${day.replace(/^0/, ' ')} ${clock} ${year}`; };
const record = (pid: number, value: unknown, name = `${pid}.json`) => writeFileSync(join(root, 'sessions', name), typeof value === 'string' ? value : JSON.stringify(value));
/** Windows does not say when a process started, so no file can be told from another program's there. */
const readsStartTimes = process.platform !== 'win32';

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'clawket-claude-holders-')); mkdirSync(join(root, 'sessions'));
  vi.stubEnv('CLAUDE_CONFIG_DIR', root); vi.stubEnv('HOME', root);
});
afterEach(() => {
  for (const child of children.splice(0)) child.kill();
  vi.unstubAllEnvs(); vi.restoreAllMocks(); rmSync(root, { recursive: true, force: true });
});

describe('Who has a Claude Code conversation open, from its own files', () => {
  it('names every live process with its program, and passes on nothing else the file holds', async () => {
    const [desktop, terminal, gone] = [running(), running(), await ended()];
    const start = (await processStartTimes([desktop])).get(desktop) ?? Date.now();
    record(desktop, { pid: desktop, sessionId: 'one', cwd: '/project', procStart: words(start), kind: 'interactive', entrypoint: 'claude-desktop',
      status: 'idle', startedAt: 1, statusUpdatedAt: 2, peerToken: 'secret', messagingSocketPath: '/private/socket' });
    record(terminal, { pid: terminal, sessionId: 'two', cwd: '/project', entrypoint: 'cli', status: 'shell', startedAt: 3 });
    record(gone, { pid: gone, sessionId: 'three', cwd: '/project', status: 'busy' });
    record(desktop, 'secret', `${desktop}.key`); record(0, 'not a holder', 'notes.json');
    const answer = await claudeHolders();
    expect(answer.owners.sort((a, b) => a.sessionId.localeCompare(b.sessionId))).toEqual([
      { sessionId: 'one', cwd: '/project', pid: desktop, status: 'idle', from: 'claude-desktop', since: 2 },
      { sessionId: 'two', cwd: '/project', pid: terminal, status: 'unknown', from: 'cli', since: 3 },
    ]);
    expect(answer.known).toBe(true);
    expect(JSON.stringify(answer)).not.toContain('secret');
    console.log('[claude holders] 2 of 3 files belong to a running process; no key left the module');
  });

  it.skipIf(!readsStartTimes)('leaves out a file whose number another program has now, by its recorded start or by when it was written', async () => {
    const [reused, older, zone] = [running(), running(), running()], now = Date.now();
    record(reused, { sessionId: 'reused', cwd: '/project', procStart: words(now - 100_000_000), status: 'busy' });
    record(older, 'half a rec'); utimesSync(join(root, 'sessions', `${older}.json`), new Date(now - 60_000), new Date(now - 60_000));
    // Written in another time zone, it is still the same process.
    record(zone, { sessionId: 'zone', cwd: '/project', procStart: words((await processStartTimes([zone])).get(zone)! + 8 * 3_600_000), status: 'busy' });
    expect(await claudeHolders()).toMatchObject({ known: true, owners: [{ sessionId: 'zone', status: 'busy' }] });
  });

  it.each([['a torn file', '{"sessionId": "on'], ['a file without a conversation', { kind: 'interactive', status: 'idle' }], ['another shape', '[]']])(
    'answers unknown for %s of a live process', async (_case, value) => {
      const pid = running(); record(pid, value);
      expect(await claudeHolders()).toEqual({ known: false, owners: [] });
    });

  it('reads a file again that was just being written, and skips the background service itself', async () => {
    const [writing, daemon] = [running(), running()];
    record(writing, '{"sessionId": "on'); record(daemon, { kind: 'daemon', cwd: '/' });
    const reading = claudeHolders();
    setTimeout(() => record(writing, { sessionId: 'one', cwd: '/project', status: 'busy' }), 10);
    expect(await reading).toMatchObject({ known: true, owners: [{ sessionId: 'one' }] });
  });

  it('is empty where Claude Code never ran, and unknown where its folder cannot be read', async () => {
    rmSync(join(root, 'sessions'), { recursive: true });
    expect(await claudeHolders()).toEqual({ known: true, owners: [] });
    writeFileSync(join(root, 'sessions'), 'not a folder');
    expect(await claudeHolders()).toEqual({ known: false, owners: [] });
  });
});

describe('What the Claude desktop app recorded', () => {
  const folder = () => join(root, 'Library', 'Application Support', 'Claude', 'claude-code-sessions', 'account', 'organization');
  const write = (name: string, value: unknown) => { mkdirSync(folder(), { recursive: true }); writeFileSync(join(folder(), name), typeof value === 'string' ? value : JSON.stringify(value)); };
  const platform = (name: NodeJS.Platform) => vi.spyOn(process, 'platform', 'get').mockReturnValue(name);
  const entry = { sessionId: 'local_1', cliSessionId: 'native', title: 'Fix the build', isArchived: false, lastActivityAt: 5, turnOpenAt: 6, lastAssistantUuid: 'reply',
    priorCliSessionIds: ['before'], postTurnSummary: { status_category: 'completed', status_detail: 'The build passes', needs_action: '', asks_user: true, summarizes_uuid: 'reply' },
    remoteMcpServersConfig: [{ token: 'secret' }] };

  it('reads the newest entry of a conversation, without the settings beside it', async () => {
    platform('darwin');
    write('local_1.json', entry); write('local_0.json', { ...entry, sessionId: 'local_0', title: 'Older', lastActivityAt: 4 });
    write('local_2.json', { sessionId: 'local_2', title: 'Never started' }); write('scheduled-tasks.json', { cliSessionId: 'other' });
    expect(Object.fromEntries(await claudeDesk())).toEqual({ native: { id: 'local_1', title: 'Fix the build', archived: false, lastActivityAt: 5, turnOpen: true,
      priorNativeIds: ['before'], lastReplyId: 'reply', summary: { state: 'completed', detail: 'The build passes', needs: '', asksUser: true, replyId: 'reply' } } });
  });

  it('follows changes, keeps an entry through a torn write and forgets a deleted one', async () => {
    platform('darwin');
    write('local_1.json', entry); expect((await claudeDesk()).get('native')?.archived).toBe(false);
    write('local_1.json', { ...entry, isArchived: true }); expect((await claudeDesk()).get('native')?.archived).toBe(true);
    write('local_1.json', '{"sessionId": "loc'); expect((await claudeDesk()).get('native')?.archived).toBe(true);
    rmSync(join(folder(), 'local_1.json')); expect((await claudeDesk()).size).toBe(0);
  });

  it.each(['linux', 'win32'] as const)('is empty on %s', async name => {
    write('local_1.json', entry); platform(name);
    expect((await claudeDesk()).size).toBe(0);
  });
});
