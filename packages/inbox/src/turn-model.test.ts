import { describe, expect, it } from 'vitest';
import {
  describeStep,
  formatElapsedClock,
  formatElapsedLabel,
  formatReceipt,
  formatSpan,
  receiptOf,
  sameWords,
  shapeTurn,
  shapeTurns,
  stepCountLabel,
  stepsPhrase,
  toolKind,
  turnStarts,
  type TurnRow,
  type TurnTool,
} from './turn-model';

// The shared rules both clients read (root AGENTS.md, Cross-Client Consistency Rule).

const t = (key: string, options?: Record<string, unknown>) => (
  key.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, token: string) => String(options?.[token] ?? ''))
);

let clock = 1_700_000_000_000;
const at = () => (clock += 1000);
const user = (id: string, patch: Partial<TurnRow> = {}): TurnRow => ({ id, role: 'user', text: 'do it', timestampMs: at(), ...patch });
const said = (id: string, text: string, patch: Partial<TurnRow> = {}): TurnRow => ({ id, role: 'assistant', text, timestampMs: at(), ...patch });
const step = (id: string, name: string, input: unknown = {}, patch: Partial<TurnTool> = {}): TurnRow => ({
  id,
  role: 'tool',
  text: '',
  timestampMs: at(),
  tool: { name, input, status: 'success', callId: id, ...patch },
});

describe('a running turn', () => {
  it('excludes the local queue from both ends of the work clock', () => {
    const rows = [
      user('original', { timestampMs: 10_000 }),
      said('reply', 'Done', { timestampMs: 12_000 }),
      user('earlier', { pending: true, timestampMs: 1_000 }),
      user('later', { pending: true, timestampMs: 25_000 }),
    ];
    expect(shapeTurn(rows, 0, rows.length - 1, false)).toMatchObject({ startedAt: 10_000, endedAt: 12_000 });
  });

  it('labels durations after the first second and omits missing or invalid times', () => {
    for (const ms of [undefined, -1, 0, 999, NaN, Infinity]) expect(formatElapsedLabel(ms, t)).toBe('');
    expect(formatElapsedLabel(1000, t)).toBe('Elapsed 0:01');
    expect(formatElapsedLabel(1_577_000, t)).toBe('Elapsed 26:17');
    expect(formatElapsedLabel(3_903_999, t)).toBe('Elapsed 1:05:03');
  });

  it('uses the active step, concurrent count or recorded total as appropriate', () => {
    const steps = ['first', 'second', 'third'];
    expect(stepCountLabel({ steps: [] }, t)).toBe('');
    expect(stepCountLabel({ steps: ['first'] }, t)).toBe('1 step');
    expect(stepCountLabel({ steps }, t)).toBe('3 steps');
    expect(stepCountLabel({ steps, current: 'first', running: 1 }, t)).toBe('Step 1');
    expect(stepCountLabel({ steps, current: 'second', running: 2 }, t)).toBe('2 steps at once');
  });
});

describe('steps', () => {
  it('names the kind of tool every backend uses', () => {
    expect(['Bash', 'exec', 'terminal', 'Edit', 'apply_patch', 'TodoWrite', 'update_plan', 'Task', 'web_search', 'mcp__linear__save_issue', 'AskUserQuestion']
      .map(toolKind)).toEqual(['command', 'command', 'command', 'edit', 'edit', 'plan', 'plan', 'agent', 'web', 'mcp', 'question']);
  });

  it('treats grep finding nothing as an answer, not a failure', () => {
    const quiet = describeStep({ name: 'exec', input: { command: 'rg -n "model" ~/x' }, status: 'error', output: '(Command exited with code 1)' }, 0);
    expect(quiet).toMatchObject({ status: 'success', neutral: 'no-match' });
    const differs = describeStep({ name: 'exec', input: { command: 'diff a b' }, status: 'error', output: '1c1\n< a\n---\n> b' }, 0);
    expect(differs).toMatchObject({ status: 'success', neutral: 'differs' });
    expect(describeStep({ name: 'exec', input: { command: 'rg -n x | head' }, status: 'error', output: '(Command exited with code 1)' }, 0).status).toBe('error');
    expect(describeStep({ name: 'exec', input: { command: 'grep -r x /nope' }, status: 'error', output: 'grep: /nope: No such file\n(Command exited with code 2)' }, 0).status).toBe('error');
  });

  it('counts every file in a Codex file change and each file once', () => {
    const change = describeStep({ name: 'apply_patch', input: JSON.stringify({ changes: [{ path: 'src/a.ts' }, { path: 'src/b.ts' }] }), status: 'success' }, 0);
    expect(change.files).toEqual(['src/a.ts', 'src/b.ts']);
    const reads = [
      describeStep({ name: 'read', input: { path: '/a' }, status: 'success' }, 0),
      describeStep({ name: 'read', input: { path: '/a' }, status: 'success' }, 1),
      describeStep({ name: 'exec', input: { command: 'x' }, status: 'success' }, 2),
    ];
    expect(stepsPhrase([change], t)).toBe('Edited 2 files');
    expect(stepsPhrase(reads, t)).toBe('Read a file, ran a command');
  });

  it('leads with edits and reads a busy run as its leading kind and the total', () => {
    const run = (name: string, input: unknown) => describeStep({ name, input, status: 'success' }, 0);
    expect(stepsPhrase([run('exec', { command: 'a' }), run('exec', { command: 'b' }), run('edit', { path: '/b' })], t))
      .toBe('Edited a file, ran 2 commands');
    expect(stepsPhrase([run('exec', { command: 'a' }), run('exec', { command: 'b' }), run('read', { path: '/a' }), run('web_search', { query: 'q' })], t))
      .toBe('Ran 2 commands, 4 steps in all');
  });
});

describe('turns', () => {
  it('opens a turn only for a prompt that reached the Agent from this user', () => {
    const rows = [
      user('a'),
      user('queued', { pending: true }),
      user('bob', { incoming: true }),
      user('system', { text: '[System] Your previous turn was interrupted by a gateway restart.' }),
      user('b'),
    ];
    expect(turnStarts(rows)).toEqual([true, false, false, false, true]);
  });

  it('keeps a guide sent into the running execution in its turn', () => {
    const rows = [user('a', { turnId: 't', idempotencyKey: 'k' }), step('s', 'exec'), user('guide', { turnId: 't' }), user('next', { turnId: 't', idempotencyKey: 'k2' })];
    expect(turnStarts(rows)).toEqual([true, false, false, true]);
  });

  it('never lets a turn span a transcript boundary', () => {
    const rows = [user('a'), step('s1', 'exec'), { id: 'reset', role: 'system', text: 'Session reset', boundary: true }, step('s2', 'exec')];
    expect(shapeTurns(rows, false).map((turn) => [turn.first, turn.last])).toEqual([[0, 1], [3, 3]]);
  });

  it('folds narration and steps, keeping a finished turn\'s last words', () => {
    const rows = [user('u'), said('n1', 'Looking around'), step('s1', 'exec', { command: 'ls' }), said('n2', 'Found it'), step('s2', 'read', { path: '/a' }), said('end', 'Done')];
    const finished = shapeTurn(rows, 0, rows.length - 1, false);
    expect(finished.folded).toEqual([1, 2, 3, 4]);
    expect(finished.anchor).toBe(5);
    expect(finished.entries.map((entry) => entry.type)).toEqual(['prompt', 'said', 'steps', 'said', 'steps']);
    const lastBeforeStep = [user('u'), step('s1', 'exec'), said('words', 'Here it is'), step('s2', 'exec')];
    expect(shapeTurn(lastBeforeStep, 0, 3, false)).toMatchObject({ folded: [1, 3], anchor: 2 });
    expect(shapeTurn(lastBeforeStep, 0, 3, true)).toMatchObject({ folded: [1, 2, 3], anchor: -1 });
  });

  it('keeps words with files in the conversation', () => {
    const rows = [user('u'), said('pic', 'Here', { attachments: true }), step('s', 'exec')];
    expect(shapeTurn(rows, 0, 2, true).folded).toEqual([2]);
  });

  it('folds live narration rows and drops one that only held a directive', () => {
    const rows = [user('u'), step('s', 'exec'), { id: 'c1', role: 'system', text: '::browser-complete{title="x"}', narration: true }, { id: 'c2', role: 'system', text: 'Checking', narration: true }];
    const turn = shapeTurn(rows, 0, 3, true);
    expect(turn.folded).toEqual([1, 2, 3]);
    expect(turn.entries.filter((entry) => entry.type === 'said')).toEqual([{ type: 'said', row: 3 }]);
  });

  it('reads a system-written prompt as an event, not a new turn', () => {
    const rows = [user('u'), step('s', 'exec'), user('sys', { text: '[System] Your previous turn was interrupted by a gateway restart. Continue.' }), said('r', 'Carrying on')];
    const [turn] = shapeTurns(rows, false);
    expect(turn!.entries).toContainEqual({ type: 'event', row: 2, event: 'gateway-restart' });
    expect(turn!.anchor).toBe(3);
  });

  it('keeps approvals in the conversation and in the record', () => {
    const rows = [user('u'), step('s', 'exec'), { id: 'ask', role: 'system', text: '', approval: true }, step('s2', 'exec')];
    const turn = shapeTurn(rows, 0, 3, false);
    expect(turn.folded).toEqual([1, 3]);
    expect(turn.entries.map((entry) => entry.type)).toEqual(['prompt', 'steps', 'approval', 'steps']);
  });
});

describe('receipt', () => {
  it('says how long, what was done and what failed', () => {
    clock = 1_700_000_000_000;
    const rows = [user('u'), step('s1', 'exec', { command: 'npm test' }, { status: 'error', output: 'boom' }), step('s2', 'exec', { command: 'ls' }), step('s3', 'read', { path: '/a' }), said('r', 'Done')];
    const [turn] = shapeTurns(rows, false);
    expect(formatReceipt(turn!, t)).toEqual({ text: 'Worked 4 s · Ran 2 commands, read a file', failed: '1 step failed' });
  });

  it('marks a page that starts mid-turn and an event-only turn', () => {
    const page = [step('s', 'exec'), said('r', 'Done')];
    expect(formatReceipt(shapeTurns(page, false)[0]!, t, true).text).toBe('Ran a command · Earlier steps are in older messages');
    const event = [user('u'), user('sys', { text: '[System] Continue.' }), said('r', 'ok')];
    expect(formatReceipt(shapeTurns(event, false)[0]!, t).text).toMatch(/System event$/);
  });

  it('formats spans compactly', () => {
    expect(formatSpan(38_900, t)).toBe('38 s');
    expect(formatSpan(160_000, t)).toBe('2 min 40 s');
    expect(formatSpan(3_900_000, t)).toBe('1 h 5 min');
  });
});

describe('receiptOf', () => {
  const only = (rows: TurnRow[]) => {
    const turns = shapeTurns(rows, false);
    expect(turns).toHaveLength(1);
    return turns[0]!;
  };

  it('counts the time from the prompt, two kinds and the failures', () => {
    clock = 1_700_000_000_000;
    const turn = only([user('u'), step('s1', 'exec', {}, { status: 'error' }), step('s2', 'exec'), step('s3', 'read', { path: '/a' }), said('r', 'Done')]);
    expect(receiptOf(turn)).toEqual({ ms: 4000, did: [{ kind: 'command', n: 2 }, { kind: 'read', n: 1 }], steps: 3, failed: 1 });
  });

  it('gives no time without a prompt, and says so only on the page where the turn began earlier', () => {
    const turn = only([step('s', 'exec'), said('r', 'Done')]);
    const seen = { did: [{ kind: 'command', n: 1 }], steps: 1, failed: 0 };
    expect(receiptOf(turn)).toEqual(seen);
    expect(receiptOf(turn, true)).toEqual({ ...seen, earlier: true });
    expect(receiptOf(only([user('u'), step('s', 'exec'), said('r', 'Done')]), true)).not.toHaveProperty('earlier');
  });

  it('knows that a woken turn is whole', () => {
    clock = 1_700_000_000_000;
    const turn = only([{ ...step('s', 'exec'), startsTurn: true }, said('r', 'Also updated.')]);
    expect(receiptOf(turn, true)).toEqual({ ms: 1000, did: [{ kind: 'command', n: 1 }], steps: 1, failed: 0 });
  });

  it('names the system event of a turn, with or without steps', () => {
    const event = user('sys', { text: '[System] Your previous turn was interrupted by a gateway restart.' });
    expect(receiptOf(only([user('u', { timestampMs: undefined }), { ...event, timestampMs: undefined }])))
      .toEqual({ did: [], steps: 0, failed: 0, event: 'gateway-restart' });
    expect(receiptOf(only([user('u'), step('s', 'exec'), event]))).toMatchObject({ steps: 1, event: 'gateway-restart' });
  });

  it('names one kind beside the total when there were more than two, unless edits lead', () => {
    const run = (...names: string[]) => receiptOf(only(names.map((name, index) => step(`s${index}`, name))));
    expect(run('exec', 'exec', 'read', 'web_search')).toEqual({ did: [{ kind: 'command', n: 2 }], more: true, steps: 4, failed: 0 });
    expect(run('exec', 'exec', 'read', 'edit')).toEqual({ did: [{ kind: 'edit', n: 1 }, { kind: 'command', n: 2 }], steps: 4, failed: 0 });
    // Three reads of one file are one file: only `more` tells this from a turn of several kinds.
    const reads = [1, 2, 3].map((id) => step(`r${id}`, 'read', { path: '/a' }));
    expect(receiptOf(only(reads))).toEqual({ did: [{ kind: 'read', n: 1 }], steps: 3, failed: 0 });
  });

  it('keeps browser steps apart from extension tools', () => {
    const turn = only(['mcp__chrome__click', 'mcp__chrome__type', 'mcp__linear__save_issue'].map((name, index) => step(`s${index}`, name)));
    expect(receiptOf(turn).did).toEqual([{ kind: 'mcp', n: 3 }]);
    // Whoever knows the browser's tools marks their steps.
    const steps = turn.steps.map((each) => (each.name.startsWith('mcp__chrome__') ? { ...each, kind: 'browser' as const } : each));
    expect(receiptOf({ ...turn, steps })).toMatchObject({ did: [{ kind: 'browser', n: 2 }, { kind: 'mcp', n: 1 }], steps: 3 });
    expect(formatReceipt({ ...turn, steps }, t).text).toBe('Took 2 steps in the browser, used an extension tool');
  });
});

describe('a turn nobody prompted', () => {
  const rows = () => [
    user('ask'), step('c1', 'Bash'), said('first', 'Added.'),
    step('c2', 'Bash', {}, {}), said('second', 'Also updated.'),
  ];
  const woken = () => rows().map((row) => (row.id === 'c2' ? { ...row, startsTurn: true } : row));

  it('keeps both replies once the backend marks where the Agent was woken', () => {
    // Without the mark (older Bridges) the two replies still read as one turn.
    expect(shapeTurns(rows(), false).map((turn) => turn.folded)).toEqual([[1, 2, 3]]);
    const turns = shapeTurns(woken(), false);
    expect(turns.map((turn) => [turn.folded, turn.anchor, turn.prompt])).toEqual([[[1], 2, 0], [[3], 4, undefined]]);
  });

  it('reports its time and never claims steps in older messages', () => {
    const turn = shapeTurns(woken(), false)[1]!;
    expect(formatReceipt(turn, t, true).text).toBe('Worked 1 s · Ran a command');
  });

  it('ignores the mark on a prompt', () => {
    expect(turnStarts([user('a'), user('b', { pending: true, startsTurn: true })])).toEqual([true, false]);
  });
});

describe('formatElapsedClock', () => {
  it('reads minutes and seconds, adding hours only when needed', () => {
    expect(formatElapsedClock(0)).toBe('0:00');
    expect(formatElapsedClock(42_400)).toBe('0:42');
    expect(formatElapsedClock(160_000)).toBe('2:40');
    expect(formatElapsedClock(3_903_000)).toBe('1:05:03');
    expect(formatElapsedClock(-5)).toBe('0:00');
  });
});

describe('the words of a history and of a run', () => {
  it('are the same where either holds the beginning of the other', () => {
    for (const [history, run] of [['The roof is dry.', 'The roof is dry.'], ['The', 'The roof is dry.'], ['The roof is dry.\n', 'The roof is dry']]) {
      expect(sameWords(history!, run!)).toBe(true);
    }
    for (const [history, run] of [['The shed', 'The roof is dry.'], ['', 'The roof'], ['The roof', ' ']]) {
      expect(sameWords(history!, run!)).toBe(false);
    }
  });

  it('say nothing while the run has written a few letters only, unless it is over', () => {
    expect(sameWords('The roof is dry.', 'The')).toBe(false);
    expect(sameWords('The roof is dry.', 'The', true)).toBe(true);
  });
});
