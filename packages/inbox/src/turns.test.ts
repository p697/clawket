import type { ChatMessage } from '@clawket/agent-protocol';
import { describe, expect, it } from 'vitest';
import { AGENTS, desk, historyOf, outline, read } from '../tests/histories';
import type { ReadOptions } from './turns';

const START = Date.parse('2026-11-02T01:00:00Z');
let count = 0;
const message = (role: ChatMessage['role'], text: string, more: Partial<ChatMessage> = {}): ChatMessage => ({
  id: `m${(count += 1)}`,
  role,
  text,
  timestampMs: START + count * 1000,
  ...more,
});
const step = (name: string, input: unknown = {}, more: Partial<NonNullable<ChatMessage['tool']>> = {}): ChatMessage =>
  message('tool', '', { tool: { name, input, status: 'success', ...more } });

/** What the engine passes for Chrome: a call may be one step, several or none. */
const browser: ReadOptions['browser'] = ({ name, input }) => {
  if (!name.startsWith('mcp__browser__')) return undefined;
  const steps = (input as { steps?: string[] }).steps ?? ['screenshot'];
  return steps.map((what) => ({ title: { say: `step.browser.${what}` }, kind: 'browser' }));
};

const HISTORIES: Record<string, { lines: string[]; skipped: string[] }> = {
  openclaw: {
    lines: [
      'me: Plan the opening day of the café',
      '  work 36000 ms; web 1, agent 1; 2 in all',
      '    | Let me look at the weather and the street fair first.',
      '    - step.web https://weather.example.com/today 3000 ms',
      '    - step.agent 1000 ms openclaw:agent:main:subagent:7f3a',
      '  said Open at eight, with tables outside. [opening-plan.pdf]',
      // The heartbeat read a file for this. Only its message counts.
      '(nobody asked)',
      '  said A table for six was booked for noon.',
      'Mina: Can we bring a dog?',
      '  work 36000 ms; command 1; 1 in all; gateway-restart',
      '    - step.command cat rules.md',
      '    | Your previous turn was interrupted by a gateway restart. Continue from where you left off.',
      '  said Yes, dogs are welcome outside.',
      'name.colleague: Thanks!',
    ],
    skipped: ['oc-reset', 'oc-weather', 'oc-spawned', 'oc-mirror', 'oc-beat-book', 'oc-quiet', 'oc-beat', 'oc-beat:call:1'],
  },
  hermes: {
    lines: [
      'me: $weather Will it rain in Lyon?',
      '  work 9000 ms; command 2, other 1; 3 in all; 1 failed',
      '    - step.other weather',
      '    - step.command curl https://weather.example.com/lyon FAILED',
      '    | The first address did not answer, trying another.',
      '    - step.command curl https://weather.example.org/lyon',
      '  said Yes, from noon on.',
    ],
    skipped: [],
  },
  'local-model': {
    lines: ['me: Sum this up\n\n📎 lease.txt', '  said A lease of five years.', 'me:  [door.jpg]', '  said A green door.'],
    skipped: [],
  },
  pi: {
    lines: [
      'me: Rename the menu file',
      '  work 8000 ms; edit 1, command 1; 3 in all; system',
      '    | Looking for it.',
      '    - step.command grep -r speisekarte src 400 ms',
      '    - step.read src/menu.ts 200 ms',
      '    - step.edit src/menu.ts 100 ms',
      '    | The menu file was renamed and its imports were updated.',
      '  said Done.',
      'me: Run the tests',
      '  work 2000 ms; command 1; 1 in all',
      '    - step.command npm test',
    ],
    skipped: [],
  },
  codex: {
    lines: [
      'me: Replace the carousel',
      '  work 9000 ms; edit 2; 1 in all',
      '    - step.edit carousel.tsx',
      '  said I will swap it for a grid.',
      'me: Keep the arrows',
      '  work 18000 ms; command 1; 1 in all',
      '    - step.command npm test -- grid 5200 ms',
      '  said The grid is in and keeps the arrows, see [the change](https://github.com/example/cafe/pull/12) and '
        + '[the grid](/work/cafe/src/grid.tsx). links /work/cafe/src/grid.tsx prs example/cafe#12',
      'me: Check the build every morning',
      '  note note.nothingToSay',
      '  work 3000 ms; command 1; 1 in all',
      '    - step.command npm run build',
      'me: Publish it',
      '  said stop.modelSignIn',
    ],
    skipped: ['cx-job-quiet'],
  },
  'claude-code': {
    lines: [
      'me: Make the front page calmer',
      '  work 33000 ms; edit 1, browser 1; 2 in all',
      '    | I start with a picture of how it is now.',
      '    - step.browser.screenshot',
      '    - step.edit /work/cafe/index.html',
      '  gave **Before** [before.png]',
      '  gave  [after.png, lost.png gone]',
      '  said Calmer now: `after.png` shows it. The build still runs in the background.',
      '(nobody asked)',
      '  work 4000 ms; command 1; 1 in all',
      '    | The build has finished, checking it.',
      '    - List the built files ls dist',
      '  said All good.',
      '(nobody asked)',
      '  note note.otherConversation',
      '  said The other conversation has the logo ready.',
      'me: Put it in',
      '  note note.stopped',
      '  work 2000 ms; command 1; 1 in all; 1 failed',
      '    - step.command cp logo.svg public/ FAILED',
    ],
    skipped: ['toolcall_g2', 'cc-notice', 'cc-other', 'cc-stop'],
  },
  'deepseek-harness': {
    lines: [
      'me: Count the tables',
      '  work 4000 ms; command 1; 1 in all',
      '    - step.command wc -l tables.csv',
      '  said There are 14.',
      'me: And chairs?',
      '  said stop.signIn DeepSeek Harness',
    ],
    skipped: [],
  },
};

it('has a history for each of the seven Agents', () => {
  expect(AGENTS).toEqual(Object.keys(HISTORIES).sort());
  expect(AGENTS).toHaveLength(7);
});

it.each(AGENTS)('reads the history of %s', (agent) => {
  const { turns, skipped } = read(agent, { desk, browser });
  expect(outline(turns)).toEqual(HISTORIES[agent]!.lines);
  expect(skipped).toEqual(HISTORIES[agent]!.skipped);
});

it('keeps what a source needs to find a message again', () => {
  const [first] = read('openclaw').turns;
  expect(first).toMatchObject({ id: 'oc-ask', me: { at: START + 4000, nonce: '1793581204000_ab12cd' } });
  expect(first!.reply[0]).toMatchObject({ id: 'oc-plan', at: START + 40_000 });
});

describe('a turn nobody asked for', () => {
  const plain = historyOf('claude-code');
  const marks = new Set(['cc-3', 'cc-5']);
  const marked = plain.map((row) => (marks.has(row.id) ? { ...row, startsTurn: true as const } : row));

  it('reads the same whether the Bridge marks it or only the notice tells', () => {
    expect(marked.filter((row) => row.startsTurn)).toHaveLength(2);
    expect(read('claude-code', { desk }, marked)).toEqual(read('claude-code', { desk }, plain));
  });

  it('leaves the notices alone where the Bridge marks', () => {
    const rows = [
      message('user', 'Build it'),
      message('assistant', 'Started.', { startsTurn: true }),
      step('Bash', { command: 'make' }),
      message('user', '<task-notification>half way</task-notification>'),
      message('assistant', 'Built.'),
    ];
    expect(outline(read('claude-code', {}, rows).turns)).toEqual([
      'me: Build it',
      '(nobody asked)',
      '  work 3000 ms; command 1; 1 in all',
      '    | Started.',
      '    - step.command make',
      '  said Built.',
    ]);
  });

  it('ends the reply before it even while nothing has been said', () => {
    const rows = [message('user', 'Go'), step('Bash', { command: 'ls' }), message('assistant', 'Done.')];
    const notice = message('user', '<ci-monitor-event>red</ci-monitor-event>');
    expect(read('claude-code', { live: true }, rows).turns[0]!.work!.receipt).toMatchObject({ steps: 1 });
    expect(outline(read('claude-code', { live: true }, [...rows, notice]).turns)).toEqual(
      outline(read('claude-code', { live: false }, rows).turns),
    );
  });

  it('gives way to a prompt that comes first', () => {
    const rows = [message('user', '[SYSTEM NOTIFICATION - NOT USER INPUT]\nready'), message('user', 'Hi'), message('assistant', 'Hello')];
    expect(outline(read('claude-code', {}, rows).turns)).toEqual(['me: Hi', '  said Hello']);
  });
});

describe('a heartbeat', () => {
  const asked = [message('user', 'Tidy up'), step('exec', { command: 'rm -r old' }), message('assistant', 'Tidy.')];
  const poll = '[OpenClaw heartbeat poll]';
  const later = (rows: ChatMessage[]) => rows.map((row, index) => ({ ...row, timestampMs: START + 9_000_000 + index * 1000 }));
  const base = ['me: Tidy up', '  work 2000 ms; command 1; 1 in all', '    - step.command rm -r old', '  said Tidy.'];

  it('that found nothing leaves no trace, and the turn before it as it was', () => {
    for (const quiet of ['HEARTBEAT_OK', 'All fine. HEARTBEAT_OK', 'NO_REPLY']) {
      const rows = [...asked, ...later([message('user', poll), step('read', { path: 'HEARTBEAT.md' }), message('assistant', quiet)])];
      const { turns, skipped } = read('openclaw', { live: true }, rows);
      expect(outline(turns)).toEqual(base);
      expect(skipped).toHaveLength(3);
    }
  });

  it('is never at work, never fails and shows only what it had to say', () => {
    const marked = later([
      message('assistant', 'Looking.', { heartbeat: true }),
      step('exec', { command: 'mail --new' }, { status: 'error' }),
      message('assistant', 'You have mail.'),
      message('system', "The agent couldn't complete this reply. Please try again."),
    ]);
    const { turns } = read('openclaw', { live: true }, [...asked, ...marked]);
    expect(outline(turns)).toEqual([...base, '(nobody asked)', '  said You have mail.']);
    expect(turns[1]).toEqual({ id: marked[2]!.id, reply: [{ id: marked[2]!.id, at: START + 9_002_000, text: 'You have mail.' }] });
  });

  it('ends at the next prompt', () => {
    const rows = [message('user', 'Read HEARTBEAT.md if it exists (workspace context).'), message('user', 'Hello'), step('exec', { command: 'date' }), message('assistant', 'HEARTBEAT_OK')];
    expect(outline(read('openclaw', {}, rows).turns)).toEqual([
      'me: Hello', '  work 2000 ms; command 1; 1 in all', '    - step.command date', '  said HEARTBEAT_OK',
    ]);
  });
});

describe('the newest turn', () => {
  const rows = [
    message('user', 'Fix it'),
    message('assistant', 'Looking.'),
    step('Bash', { command: 'npm test' }, { status: 'running' }),
  ];

  it('has a running step and folds what was said before it', () => {
    expect(outline(read('codex', { live: true }, rows).turns)).toEqual([
      'me: Fix it', '  work 2000 ms; command 1; 1 in all', '    | Looking.', '    - step.command npm test RUNNING',
    ]);
  });

  it('keeps its last words once it is over', () => {
    expect(outline(read('codex', {}, rows).turns)).toEqual([
      'me: Fix it', '  work 2000 ms; command 1; 1 in all', '    - step.command npm test', '  said Looking.',
    ]);
  });
});

it('says that a turn began earlier only when there is an older page', () => {
  const rows = [step('Bash', { command: 'ls' }), message('assistant', 'Done.')];
  expect(read('codex', { older: true }, rows).turns[0]!.work!.receipt.earlier).toBe(true);
  expect(read('codex', {}, rows).turns[0]!.work!.receipt.earlier).toBeUndefined();
  const reset = message('system', 'Context compacted');
  expect(read('openclaw', { older: true }, [reset, ...rows]).turns[0]!.work!.receipt.earlier).toBeUndefined();
});

it('counts browser steps as they are shown', () => {
  const rows = [
    message('user', 'Look at the page'),
    step('mcp__browser__batch', { steps: ['open', 'click'] }),
    step('mcp__browser__tabs', { steps: [] }, { status: 'error' }),
    step('mcp__other__tool', {}),
    message('assistant', 'Seen.'),
  ];
  expect(outline(read('claude-code', { browser }, rows).turns)).toEqual([
    'me: Look at the page', '  work 4000 ms; browser 2, mcp 1; 3 in all',
    '    - step.browser.open', '    - step.browser.click', '    - step.mcp', '  said Seen.',
  ]);
  expect(read('claude-code', {}, rows).turns[0]!.work!.receipt).toMatchObject({ steps: 3, failed: 1 });
});

describe('without the files of a computer', () => {
  it('shows the text a Bridge prepared and what the message carries', () => {
    const attachments = [{ type: 'file' as const, mimeType: 'text/plain', name: 'report.txt', artifactId: 'file_1' }];
    const rows = [message('user', 'Report'), message('assistant', 'See [it](/work/report.txt)', { artifactDisplayText: 'See it', attachments })];
    const [turn] = read('hermes', {}, rows).turns;
    expect(turn!.reply).toEqual([{ id: rows[1]!.id, at: rows[1]!.timestampMs, text: 'See it', files: [{ ref: 'file_1', name: 'report.txt', image: false }] }]);
  });

  it('counts a call that hands over files as a step', () => {
    const rows = [message('user', 'Show me'), step('SendUserFile', { files: ['a.png'] }), message('assistant', 'There.')];
    expect(outline(read('claude-code', {}, rows).turns)).toEqual([
      'me: Show me', '  work 2000 ms; message 1; 1 in all', '    - step.message', '  said There.',
    ]);
  });
});

it('shows files that were handed over in their place, and the same picture once', () => {
  const give = (files: unknown, more = {}) => step('SendUserFile', { files }, more);
  const rows = [
    message('user', 'Look'),
    give(['one/shot.png']),
    message('assistant', 'Here: [the one](one/shot.png), [another](two/shot.png), ![drawn](three/view.png), [a film](walk.mp4).', {
      attachments: [
        { type: 'image', mimeType: 'image/png', name: 'shot.png', artifactId: 'file_1' },
        { type: 'image', mimeType: 'image/png', name: 'plan.png', artifactId: 'file_2' },
        { type: 'file', mimeType: 'application/json', name: 'named-only.json', artifactId: 'file_3' },
      ],
    }),
    give('shot.png'),
  ];
  const [turn] = read('claude-code', { desk }, rows).turns;
  expect(turn!.reply.map((said) => [said.gave, said.files?.map((file) => file.ref ?? file.gone)])).toEqual([
    [true, ['ref:one/shot.png']],
    [undefined, ['ref:two/shot.png', 'ref:walk.mp4', 'file_2']],
  ]);
  expect(Object.keys(turn!.reply[1]!.links!)).toEqual(['one/shot.png', 'two/shot.png', 'three/view.png', 'walk.mp4']);
  // What was no list of files stays a step.
  expect(turn!.work!.entries).toEqual([{ steps: [{ title: { say: 'step.message' }, kind: 'message' }] }]);
});

it('names other people, never the user', () => {
  const attribution = { channel: 'slack', sender: { id: 'U1', username: 'mina' } };
  const from = (more: Partial<ChatMessage>) => read('openclaw', {}, [message('user', 'Hi', more)]).turns[0]!.me!.from;
  expect(from({ attribution })).toBe('mina');
  expect(from({ attribution: { channel: 'slack', sender: { id: 'U1' } } })).toEqual({ say: 'name.colleague' });
  expect(from({ attribution, sentLocally: true })).toBeUndefined();
  expect(from({})).toBeUndefined();
});

it('takes a bare NO for an answer, and what is left of NO_REPLY for silence', () => {
  const said = (text: string) => read('openclaw', {}, [message('user', 'Open?'), message('assistant', text)]).turns[0]!.reply.length;
  expect(['NO', 'NO_REPLY', ' NO_REPLY ', 'NO_RE', ''].map(said)).toEqual([1, 0, 0, 0, 0]);
});

/** Small and repeatable, so a failure can be read again from its number. */
function random(seed: number) {
  let state = seed * 2_654_435_761;
  return (below: number) => {
    state = (Math.imul(state ^ (state >>> 15), 2_246_822_507) + 0x9e3779b9) >>> 0;
    return state % below;
  };
}

function anyHistory(seed: number): ChatMessage[] {
  const pick = random(seed + 1);
  const marks = pick(2) === 0;
  const messages: ChatMessage[] = [];
  const open: { id: string; name: string }[] = [];
  const add = (role: ChatMessage['role'], text: string, more: Partial<ChatMessage> = {}) =>
    messages.push({ id: `id${messages.length}.`, role, text: text.replace('#', `id${messages.length}.`), timestampMs: START + messages.length * 1000, ...more });
  const tool = (name: string, input: unknown, more = {}) => {
    const id = `id${messages.length}.`;
    return { tool: { name, input: { ...(input as object), description: id }, status: 'success' as const, ...more } };
  };
  for (let length = 1 + pick(24); length > 0; length -= 1) {
    const starts = marks && pick(4) === 0 ? { startsTurn: true as const } : {};
    switch (pick(14)) {
      case 0: add('user', 'please #'); break;
      case 1: add('user', 'please #', { turnId: 'same' }); break;
      case 2: add('user', '', { text: '<task-notification>done</task-notification>' }); break;
      case 3: add('user', 'Another Claude session sent a message: #'); break;
      case 4: add('user', '[Request interrupted by user]'); break;
      case 5: add('user', '[System] Your previous turn was interrupted by a gateway restart #'); break;
      case 6: add('assistant', 'words #', starts); break;
      case 7: add('assistant', 'words #', { heartbeat: true }); break;
      case 8: add('assistant', pick(2) ? 'NO_REPLY' : '<heartbeat></heartbeat>', starts); break;
      case 9: add('tool', '', { ...tool('Bash', { command: 'ls' }), ...starts }); break;
      case 10: add('tool', '', tool('SendUserFile', { files: ['a.png'], caption: `id${messages.length}.` }, pick(3) ? {} : { status: 'error' })); break;
      case 11: {
        const callId = `call-${messages.length}`;
        open.push({ id: callId, name: 'exec' });
        add('assistant', '', tool('exec', { command: 'ls' }, { callId, status: 'running' }));
        break;
      }
      case 12: {
        const call = open.splice(pick(open.length || 1), 1)[0];
        // Its own input is only read when the call is on another page, or behind a reset.
        if (call) add('tool', 'result', tool(call.name, {}, { callId: call.id }));
        break;
      }
      default:
        add('system', ['Session reset', 'something happened #', 'The model is rate limited. Try again shortly.'][pick(3)]!);
    }
  }
  return messages;
}

it('puts every message in exactly one place, whatever the history', () => {
  const places = { me: 0, reply: 0, work: 0, skipped: 0 };
  for (let seed = 0; seed < 2000; seed += 1) {
    const messages = anyHistory(seed);
    const options = { desk: seed % 3 ? desk : undefined, live: seed % 2 === 0, older: seed % 5 === 0 };
    const { turns, skipped } = read('openclaw', options, messages);
    const replies = turns.flatMap((turn) => turn.reply.map((said) => said.id));
    const me = turns.map((turn) => turn.me?.text ?? '').join('\n');
    const work = JSON.stringify(turns.map((turn) => turn.work?.entries));
    for (const { id } of messages) {
      const found = {
        me: me.split(id).length - 1,
        reply: replies.filter((other) => other === id).length,
        work: work.split(id).length - 1,
        skipped: skipped.filter((other) => other === id).length,
      };
      const total = found.me + found.reply + found.work + found.skipped;
      if (total !== 1) throw new Error(`History ${seed}: ${id} was found ${total} times\n${JSON.stringify({ found, messages, turns, skipped }, null, 1)}`);
      for (const place of Object.keys(places) as (keyof typeof places)[]) places[place] += found[place];
    }
  }
  console.log(`2000 histories: ${JSON.stringify(places)}`);
  expect(Math.min(...Object.values(places))).toBeGreaterThan(500);
});
