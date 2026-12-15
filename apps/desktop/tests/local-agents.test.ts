import { it, expect } from 'vitest';
import { manualStarts, needsFolder, remainingStarts, startLocal, webSelection } from '../src/local-agents';
import { type Agent, type Thread, identity } from '../src/model';

const device = (id: string, extra: Partial<Agent> = {}): Agent => ({
  id, backend: 'codex', label: 'Codex', installed: true, connected: false, issue: 'stopped',
  sessions: [], projects: [], create: false, images: false, ...extra,
});
const row = (id: string, key: string, updated: number, extra: Partial<Thread> = {}): Thread => ({
  id, key, updated, active: false, preview: '', title: key, mode: 'send', ...extra,
});
it('starts only eligible local scopes, serially, even when one refuses', async () => {
  const events: string[] = [];
  await startLocal([device('codex'), device('pi', { backend: 'pi' }),
    device('peer-x', { machine: 'elsewhere' }), device('broken', { issue: 'unverified' }),
    device('running', { connected: true }), device('missing', { installed: false }),
    device('recovering', { reconnecting: true }), device('pi:saved', { backend: 'pi', project: 'work' }),
    device('openclaw', { backend: 'openclaw' })], async id => {
    events.push(id);
    await Promise.resolve();
    events.push('end');
    if (id === 'codex') throw Error();
  });
  expect(events).toEqual(['codex', 'end', 'pi:saved', 'end', 'openclaw', 'end']);
});
it('remembers only explicit folder, sign-in and device approval steps on this computer', () => {
  const pi = device('pi', { backend: 'pi', issue: 'project_required' });
  const login = device('claude-code', { backend: 'claude-code', issue: 'sign_in_required' });
  const approval = device('openclaw', { backend: 'openclaw', issue: 'approval_required' });
  expect(manualStarts([
    pi, login, approval, device('ready'), device('pi:saved', { backend: 'pi', project: 'work' }),
    { ...pi, machine: 'elsewhere' }, { ...approval, remoteGroup: 'peer' },
    { ...login, connected: true }, { ...login, installed: false }, { ...approval, reconnecting: true },
  ])).toEqual([pi, login, approval]);
  expect(needsFolder(pi)).toBe(true);
  expect(needsFolder({ ...pi, backend: 'codex' })).toBe(false);
  expect(needsFolder({ ...pi, project: 'work' })).toBe(false);
});

it('retires resolved reminders without offering a replacement or a newly discovered connection', () => {
  const pi = device('pi', { backend: 'pi' });
  const login = device('claude-code', { backend: 'claude-code', issue: 'sign_in_required' });
  const original = manualStarts([pi, login]);
  const ready = { ...login, issue: 'stopped' };
  expect(manualStarts([pi, device('pi:work', { backend: 'pi', connected: true }), ready], original)).toEqual([ready]);
  expect(manualStarts([pi, { ...login, connected: true }], original)).toEqual([pi]);
  expect(manualStarts([{ ...pi, backend: 'codex' }, { ...login, id: 'new' }], original)).toEqual([]);
  expect(manualStarts([pi], [])).toEqual([]);
});

it('suggests only actual local main and recent scopes without silently truncating a grant', () => {
  const here = { connected: true, issue: undefined };
  const recent = row('codex', 'new', 2);
  const main = row('hermes', 'main', 0, { direct: 'main', nativeMain: true });
  expect(webSelection([
    device('codex', { ...here, sessions: [row('codex', 'old', 1), recent, row('codex', 'OpenClaw conversation x', 3)] }),
    device('hermes', { ...here, backend: 'hermes', sessions: [row('hermes', 'other', 10), main] }),
    device('openclaw', { ...here, backend: 'openclaw', sessions: [row('openclaw', 'other', 1)] }),
    device('peer-x', { ...here, machine: 'elsewhere', sessions: [row('peer-x', 'private', 1)] }),
    device('cached', { sessions: [row('cached', 'private', 1)] }),
  ])).toEqual([identity(recent), identity(main)]);
  expect(webSelection(Array.from({ length: 13 }, (_, i) =>
    device(String(i), { ...here, sessions: [row(String(i), 'x', 1)] })))).toEqual([]);
});

it('shows only unresolved local starts and keeps the actionable cause instead of a later stopped result', async () => {
  const requests = [device('codex'), device('pi:saved'), device('openclaw'), device('hermes')];
  const failures = await startLocal(requests, async (id) => {
    if (id !== 'hermes') throw new Error('private data');
  });
  expect([...failures.keys()]).toEqual(['codex', 'pi:saved', 'openclaw']);
  const live = { connected: true, issue: undefined };
  const results = remainingStarts(requests, [
    device('codex', live),
    device('pi:saved'),
    device('openclaw', { ...live, issue: 'approval_required' }),
    device('hermes', { ...live, machine: 'elsewhere' }),
  ], failures, error => error instanceof Error ? 'sign_in_required' : undefined);
  expect([...results]).toEqual([
    ['pi:saved', 'sign_in_required'],
    ['openclaw', 'approval_required'],
    ['hermes', 'unavailable'],
  ]);
});
