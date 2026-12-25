import { it, expect } from 'vitest';
import { isSystemPrompt } from '@clawket/inbox';
import type { HistoryMessage } from '../src/model';
import { buildTurns, findTurn, receipt, stepsPhrase, describe } from '../src/work';

let clock = 1_000_000;
const at = () => (clock += 1000);
const user = (id: string, text = 'do it'): HistoryMessage => ({ id, role: 'user', text, timestampMs: at() });
const said = (id: string, text: string): HistoryMessage => ({ id, role: 'assistant', text, timestampMs: at() });
const tool = (
  id: string,
  name: string,
  input: unknown,
  status: 'success' | 'error' | 'running' | 'unknown' = 'success',
  output?: unknown,
): HistoryMessage => ({
  id,
  role: 'tool',
  text: '',
  timestampMs: at(),
  tool: { name, status, callId: 'c-' + id, input, output },
});

it('keeps one receipt per turn and folds narration between steps', () => {
  const rows = [
    user('u1'),
    said('n1', 'Looking at the config first.'),
    tool('t1', 'read', { path: '/Users/me/a.json' }),
    tool('t2', 'exec', { command: 'openclaw status' }),
    said('n2', 'Gateway restarted; trying the batch entry.'),
    tool('t3', 'exec', { command: 'openclaw config set x' }, 'error', 'timed out'),
    said('r1', 'Done. Default model switched.'),
    user('u2', 'hi'),
    said('r2', 'hello'),
  ];
  const turns = buildTurns(rows, false);
  expect(turns).toHaveLength(1);
  const [turn] = turns;
  expect(turn.steps).toHaveLength(3);
  expect(turn.folded.sort()).toEqual([1, 2, 3, 4, 5]);
  expect(turn.anchor).toBe(6);
  expect(turn.failed).toBe(1);
  expect(turn.entries.filter((e) => e.type === 'steps')).toHaveLength(2);
  const line = receipt(turn);
  expect(line.text).toMatch(/^工作了 \d+ 秒 · 运行了 2 个命令，读了 1 个文件$/);
  expect(line.failed).toBe('1 步出错');
});

it('keeps a finished turn’s last words visible even when a step followed them', () => {
  const rows = [user('u1'), said('n1', 'Sending it to Slack now.'), tool('t1', 'message', { action: 'send' })];
  const [turn] = buildTurns(rows, false);
  expect(turn.folded).toEqual([2]);
  expect(turn.anchor).toBe(1);
});

it('places a receipt on its own when the turn said nothing', () => {
  const rows = [user('u1'), tool('t1', 'message', { action: 'send' })];
  const [turn] = buildTurns(rows, false);
  expect(turn.anchor).toBe(-1);
  expect(turn.last).toBe(1);
});

it('folds every narration of the running turn into the live bar', () => {
  const rows = [
    user('u1'),
    said('n1', 'Checking.'),
    tool('t1', 'bash', { command: 'ls' }, 'running'),
    { id: 'comment-r', role: 'system', text: 'Now the tests.' } as HistoryMessage,
  ];
  const [turn] = buildTurns(rows, true);
  expect(turn.live).toBe(true);
  expect(turn.anchor).toBe(-1);
  expect(turn.folded.sort()).toEqual([1, 2, 3]);
});

it('treats OpenClaw continuation prompts as events, not as a new turn of the user', () => {
  const injected = user(
    'sys',
    '[System] Your previous turn was interrupted by a gateway restart while OpenClaw was waiting on tool/model work.',
  );
  expect(isSystemPrompt(injected)).toBe(true);
  const rows = [user('u1'), tool('t1', 'exec', { command: 'a' }), injected, tool('t2', 'exec', { command: 'b' }), said('r', 'ok')];
  const turns = buildTurns(rows, false);
  expect(turns).toHaveLength(1);
  expect(turns[0].steps).toHaveLength(2);
  expect(turns[0].entries.find((e) => e.type === 'event')).toMatchObject({
    row: 2,
    label: 'Gateway 重启后，Agent 自动接着做',
  });
  expect(turns[0].folded).not.toContain(2);
});

it('does not count grep finding nothing as a failure', () => {
  const quiet = describe(tool('g', 'exec', { command: 'rg -n "model" ~/x' }, 'error', '(Command exited with code 1)'), 0);
  expect(quiet).toMatchObject({ status: 'success', neutral: '无匹配' });
  const loud = describe(tool('g2', 'exec', { command: 'rg -n x | head' }, 'error', '(Command exited with code 1)'), 0);
  expect(loud.status).toBe('error');
  const broken = describe(tool('g3', 'exec', { command: 'grep -r x /nope' }, 'error', 'grep: /nope: No such file\n(Command exited with code 2)'), 0);
  expect(broken.status).toBe('error');
});

it('follows a record across a page load and a live-to-history swap', () => {
  const live = [user('local-n'), tool('activity-x', 'exec', { command: 'a' }, 'running')];
  live[0].idempotencyKey = 'n';
  live[1].tool!.callId = 'x';
  const [running] = buildTurns(live, true);
  const pin = new Set(running.ids);
  const saved = [
    user('older'),
    said('o', 'earlier'),
    { ...user('gw:1'), idempotencyKey: 'n' },
    { ...tool('gw:2', 'exec', { command: 'a' }), tool: { name: 'exec', status: 'success' as const, callId: 'x' } },
    said('gw:3', 'done'),
  ];
  const turn = findTurn(buildTurns(saved, false), pin);
  expect(turn?.first).toBe(2);
  expect(turn?.key).toBe(running.key);
});

it('reads Codex, Claude Code and Hermes tools as the same kinds', () => {
  const kinds = [
    describe(tool('a', 'Bash', { command: 'npm test', description: 'Run tests' }), 0),
    describe(tool('b', 'Edit', { file_path: '/Users/me/x.ts', old_string: 'a', new_string: 'b' }), 0),
    describe(tool('c', 'terminal', 'git status'), 0),
    describe(tool('d', 'exec', { command: '/bin/zsh -lc "git diff"' }), 0),
    describe(tool('e', 'TodoWrite', { todos: [] }), 0),
    describe(tool('f', 'Task', { description: 'Research' }), 0),
    describe(tool('g', 'mcp__linear__save_issue', { title: 'x' }), 0),
  ];
  expect(kinds.map((k) => k.kind)).toEqual(['command', 'edit', 'command', 'command', 'plan', 'agent', 'mcp']);
  expect(kinds[1].target).toBe('~/x.ts');
  expect(kinds[3].target).toBe('git diff');
  expect(kinds[0].title).toBe('Run tests');
});

it('names edits first and counts distinct files once', () => {
  const steps = [
    describe(tool('a', 'read', { path: '/a' }), 0),
    describe(tool('b', 'read', { path: '/a' }), 1),
    describe(tool('c', 'exec', { command: 'x' }), 2),
    describe(tool('d', 'exec', { command: 'y' }), 3),
    describe(tool('e', 'exec', { command: 'z' }), 4),
    describe(tool('f', 'edit', { path: '/b' }), 5),
  ];
  expect(stepsPhrase(steps)).toBe('改了 1 个文件，运行了 3 个命令');
});

it('ignores turns without steps and never crosses a reset boundary', () => {
  const rows: HistoryMessage[] = [
    user('u1'),
    said('r1', 'plain'),
    tool('t0', 'exec', { command: 'a' }),
    { id: 'b', role: 'system', text: 'reset', boundary: 'reset' },
    tool('t1', 'exec', { command: 'b' }),
  ];
  const turns = buildTurns(rows, false);
  expect(turns.map((t) => [t.first, t.last])).toEqual([
    [0, 2],
    [4, 4],
  ]);
  expect(turns[1].prompt).toBeUndefined();
  expect(receipt(turns[1], true).text).toBe('运行了 1 个命令 · 更早的步骤在旧消息里');
});

it('drops a live note that only held a Codex app directive', () => {
  const rows: HistoryMessage[] = [
    user('u1'),
    tool('t1', 'bash', { command: 'ls' }),
    { id: 'comment-d', role: 'system', text: '::browser-complete{url="x"}' },
    tool('t2', 'bash', { command: 'pwd' }, 'running'),
  ];
  const [turn] = buildTurns(rows, true);
  expect(turn.folded).toContain(2);
  expect(turn.entries.some((e) => e.type === 'said')).toBe(false);
});
