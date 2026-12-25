import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SessionMessage } from '@anthropic-ai/claude-agent-sdk';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

/** The real SDK; only counts how often it was asked to read a file itself instead of the rows handed to it. */
const sdk = vi.hoisted(() => ({ fileReads: 0, arranging: undefined as undefined | (() => void), read: undefined as any }));
vi.mock('@anthropic-ai/claude-agent-sdk', async original => {
  const actual = await original<typeof import('@anthropic-ai/claude-agent-sdk')>();
  sdk.read = actual.getSessionMessages;
  return { ...actual, getSessionMessages: async (id: string, options?: Parameters<typeof actual.getSessionMessages>[1]) => {
    if (options?.sessionStore) sdk.arranging?.(); else sdk.fileReads++;
    return actual.getSessionMessages(id, options);
  } };
});
import { claudeHistoryPage } from './history-page.js';
import { claudeSessionMessages } from './history-tail.js';

const MiB = 1024 * 1024, SESSION = '00000000-0000-4000-9000-000000000001', LIMIT = 10_001;
type Fields = Record<string, unknown>;
let root = '', cwd = '', folder = '', file = '';
const configured = process.env.CLAUDE_CONFIG_DIR;
beforeAll(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'clawket-claude-tail-')));
  cwd = join(root, 'project'); mkdirSync(cwd);
  folder = join(root, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-')); mkdirSync(folder, { recursive: true });
  file = join(folder, `${SESSION}.jsonl`);
  process.env.CLAUDE_CONFIG_DIR = root;
});
afterEach(() => { sdk.arranging = undefined; });
afterAll(() => {
  if (configured === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = configured;
  rmSync(root, { recursive: true, force: true });
});

/** Writes rows the way Claude Code 2.1 does: its key order, one row per content block, a parent for each. */
class Transcript {
  readonly lines: string[] = [];
  parent: string | null = null;
  private count = 0;
  private clock = Date.parse('2026-01-01T00:00:00Z');
  id(): string { return `00000000-0000-4000-8000-${String(++this.count).padStart(12, '0')}`; }
  private stamp(): string { this.clock += 1_000; return new Date(this.clock).toISOString(); }
  row(type: string, extra: Fields, at: { parent?: string | null; sidechain?: boolean; aside?: boolean; uuid?: string } = {}): string {
    const uuid = at.uuid ?? this.id(), parent = at.parent === undefined ? this.parent : at.parent;
    this.lines.push(JSON.stringify({ parentUuid: parent, isSidechain: at.sidechain === true, ...(at.sidechain ? { agentId: 'agent-1' } : {}), type, ...extra, uuid,
      timestamp: this.stamp(), sessionId: SESSION }));
    if (!at.sidechain && !at.aside) this.parent = uuid;
    return uuid;
  }
  user(content: unknown, extra: Fields = {}): string { return this.row('user', { message: { role: 'user', content }, ...extra }); }
  say(text: string, reply = `msg_${this.id().slice(-6)}`, end = true): string {
    return this.row('assistant', { message: { id: reply, type: 'message', role: 'assistant', model: 'claude-test', stop_reason: end ? 'end_turn' : 'tool_use', content: [{ type: 'text', text }] } });
  }
  use(call: string, reply: string, at?: Parameters<Transcript['row']>[2]): string {
    return this.row('assistant', { message: { id: reply, type: 'message', role: 'assistant', model: 'claude-test', stop_reason: 'tool_use',
      content: [{ type: 'tool_use', id: call, name: 'Bash', input: { command: 'cat “file”' } }] } }, at);
  }
  result(call: string, assistant: string, output = 'ok', at?: Parameters<Transcript['row']>[2]): string {
    return this.row('user', { message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: call, content: output, is_error: false }] }, toolUseResult: { stdout: output }, sourceToolAssistantUUID: assistant }, at);
  }
  /** A question, two steps that belong to one reply each, and the answer. */
  turn(name: string, output?: string): string {
    this.user(`Question ${name} 你好`);
    for (const step of [1, 2]) {
      this.say(`Step ${step} of ${name}`, `msg_${name}_${step}`, false);
      this.result(`call_${name}_${step}`, this.use(`call_${name}_${step}`, `msg_${name}_${step}`), output);
    }
    return this.say(`Answer ${name}`, `msg_${name}_end`);
  }
  /** Rows of no conversation, such as file snapshots, in lines of at most 2 MiB. */
  bulk(bytes: number): this {
    for (let left = bytes; left > 0; left -= 2 * MiB) this.lines.push(JSON.stringify({ type: 'file-history-snapshot', messageId: this.parent, snapshot: 'x'.repeat(Math.min(left, 2 * MiB)) }));
    return this;
  }
  /** `kept`: rows Claude carries over the compaction without writing them again. */
  compact(kind: 'plain' | 'messages' | 'segment' = 'plain', kept: string[] = []): void {
    const summary = this.id(), before = this.parent, metadata: Fields = { trigger: 'auto', preTokens: 100_000 };
    if (kind === 'messages') metadata.preservedMessages = { anchorUuid: summary, uuids: kept, allUuids: kept };
    if (kind === 'segment') metadata.preservedSegment = { headUuid: kept[0], anchorUuid: summary, tailUuid: kept.at(-1) };
    this.parent = null;
    const boundary = { logicalParentUuid: before, subtype: 'compact_boundary', content: 'Conversation compacted', isMeta: false, level: 'info', compactMetadata: metadata };
    const uuid = this.id();
    this.lines.push(JSON.stringify({ parentUuid: null, logicalParentUuid: before, isSidechain: false, type: 'system', ...boundary, timestamp: this.stamp(), uuid, sessionId: SESSION }));
    this.parent = uuid;
    this.row('user', { message: { role: 'user', content: 'This session is being continued from a previous conversation.' }, isVisibleInTranscriptOnly: true, isCompactSummary: true }, { uuid: summary });
  }
  text(): string { return this.lines.join('\n') + '\n'; }
}

type Route = 'tail' | 'file';
/** The first page through both readers; returns whether the tail sufficed. */
async function compareFirst(label: string): Promise<Route> {
  const expected = await claudeHistoryPage(SESSION, cwd, undefined, sdk.read);
  sdk.fileReads = 0;
  expect(await claudeHistoryPage(SESSION, cwd), label).toStrictEqual(expected);
  return sdk.fileReads ? 'file' : 'tail';
}
/** Every message and every page. */
async function compare(label: string, dir = cwd): Promise<{ route: Route; messages: number; pages: number }> {
  const full: SessionMessage[] = await sdk.read(SESSION, { dir, limit: LIMIT });
  sdk.fileReads = 0;
  expect(await claudeSessionMessages(SESSION, { dir, limit: LIMIT }), label).toStrictEqual(full);
  const route: Route = sdk.fileReads ? 'file' : 'tail';
  let cursor: string | undefined, pages = 0;
  do {
    const expected = await claudeHistoryPage(SESSION, dir, cursor, async () => full);
    expect(await claudeHistoryPage(SESSION, dir, cursor), `${label}, page ${pages + 1}`).toStrictEqual(expected);
    cursor = expected.nextCursor; pages++;
  } while (cursor);
  return { route, messages: full.length, pages };
}
const long = () => new Transcript().bulk(6 * MiB);
/** The uuids of the last conversation rows, which a compaction can carry over. */
const lastRows = (t: Transcript, count: number) => t.lines.map(line => JSON.parse(line)).filter(row => ['user', 'assistant'].includes(row.type)).slice(-count).map(row => row.uuid as string);

const FIXTURES: Record<string, { route: Route; build: () => Transcript | string }> = {
  'a compaction': { route: 'tail', build: () => { const t = long(); t.turn('old'); t.compact(); t.turn('a'); t.turn('b'); return t; } },
  'a compaction that kept messages': { route: 'tail', build: () => { const t = long(); t.turn('old'); t.turn('kept'); t.compact('messages', lastRows(t, 4)); t.turn('a'); return t; } },
  'a compaction that kept a segment': { route: 'tail', build: () => { const t = long(); t.turn('old'); t.turn('kept'); t.compact('segment', lastRows(t, 4)); t.turn('a'); return t; } },
  'three compactions, the last two with kept messages': { route: 'tail', build: () => {
    const t = long(); t.turn('one'); t.compact(); t.turn('two'); t.turn('three'); t.compact('messages', lastRows(t, 3)); t.turn('four'); t.turn('five'); t.compact('segment', lastRows(t, 5)); t.turn('six'); return t;
  } },
  'a kept message that an earlier compaction had kept too': { route: 'tail', build: () => {
    const t = long(); t.turn('one'); t.turn('two'); const kept = lastRows(t, 2); t.compact('messages', kept); t.compact('messages', kept); t.turn('three'); return t;
  } },
  'nothing said since the compaction': { route: 'tail', build: () => { const t = long(); t.turn('old'); t.compact(); return t; } },
  'no compaction': { route: 'tail', build: () => { const t = long(); for (let n = 0; n < 60; n++) t.turn(`n${n}`); return t; } },
  'a short transcript': { route: 'file', build: () => { const t = new Transcript(); t.turn('a'); t.compact(); t.turn('b'); return t; } },
  'pages of older messages': { route: 'tail', build: () => { const t = long(); t.turn('old'); t.compact(); for (let n = 0; n < 60; n++) t.turn(`n${n}`); return t; } },
  '10 MiB since the compaction': { route: 'tail', build: () => { const t = long(); t.turn('old'); t.compact(); for (let n = 0; n < 40; n++) t.turn(`n${n}`, '输出 "line"\n'.repeat(4_000)); return t; } },
  'kept messages far before the compaction': { route: 'tail', build: () => { const t = long(); t.turn('old'); t.turn('kept'); const kept = lastRows(t, 4); t.bulk(9 * MiB); t.compact('messages', kept); t.turn('a'); return t; } },
  // In the next two no row near the end names the missing ones, except the compaction itself.
  'a kept segment far before the compaction': { route: 'tail', build: () => {
    const t = long(); t.turn('old'); t.turn('kept'); const kept = lastRows(t, 5).slice(0, 4); t.bulk(9 * MiB); t.turn('late'); t.compact('segment', kept); t.turn('a'); return t;
  } },
  'kept messages with the first far before the others': { route: 'tail', build: () => {
    const t = long(); t.turn('old'); const first = lastRows(t, 1); t.turn('more'); t.bulk(6 * MiB); t.turn('late'); t.compact('messages', [...first, ...lastRows(t, 7)]); t.turn('a'); return t;
  } },
  'a compaction more than 64 MiB back': { route: 'file', build: () => { const t = long(); t.turn('old'); t.compact(); t.turn('a'); t.bulk(66 * MiB); t.turn('b'); return t; } },
  'tools run in parallel, answered out of order': { route: 'tail', build: () => {
    const t = long(); t.turn('old'); t.compact(); t.user('Do three things');
    const calls = ['p1', 'p2', 'p3'].map(call => ({ call, uuid: t.use(call, 'msg_parallel') }));
    for (const { call, uuid } of [calls[1], calls[2], calls[0]]) t.result(call, uuid, `done ${call}`, { parent: uuid, aside: true });
    t.parent = calls[0].uuid; t.say('All three are done'); return t;
  } },
  'parallel tools kept across a compaction': { route: 'tail', build: () => {
    const t = long(); t.turn('old'); t.user('Do two things');
    const first = t.use('k1', 'msg_kept'), second = t.use('k2', 'msg_kept');
    t.result('k1', first, 'one', { parent: first, aside: true }); const last = t.result('k2', second, 'two');
    t.compact('messages', [second, last]); t.say('Both are done'); return t;
  } },
  'a kept reply that begins the readable part': { route: 'file', build: () => {
    // Nothing before it proves that no row of this reply lies further back.
    const t = new Transcript(); t.user('Start'); const first = t.use('k1', 'msg_kept'); t.result('k1', first, 'one', { parent: first, aside: true });
    t.bulk(66 * MiB); const second = t.use('k2', 'msg_kept', { parent: first }), last = t.result('k2', second, 'two');
    t.compact('messages', [second, last]); t.say('Both are done'); return t;
  } },
  'subagent rows between the turns': { route: 'tail', build: () => {
    const t = long(); t.turn('old'); t.compact(); t.turn('a');
    let parent: string | null = null;
    for (let n = 0; n < 6; n++) { parent = t.use(`side${n}`, `msg_side${n}`, { sidechain: true, parent }); parent = t.result(`side${n}`, parent, 'side', { sidechain: true, parent }); }
    t.turn('b'); t.use('side-last', 'msg_side_last', { sidechain: true, parent }); return t;
  } },
  'only subagent rows since the compaction': { route: 'file', build: () => {
    const t = long(); t.turn('old'); const last = t.parent; t.compact('messages', lastRows(t, 2)); t.lines.pop();
    t.use('side', 'msg_side', { sidechain: true, parent: null }); t.parent = last; return t;
  } },
  'replies to background work': { route: 'tail', build: () => {
    const t = long(); t.turn('old'); t.compact(); t.turn('a');
    t.user('<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n</task-notification>', { origin: { kind: 'task-notification' }, isMeta: true }); t.say('The build passed');
    t.user('<side-sessions-event>\ndone\n</side-sessions-event>', { origin: { kind: 'task-notification' } }); t.say('The other session is done');
    t.user('[SYSTEM NOTIFICATION] Wake', { isMeta: true }); t.say('Woken again'); return t;
  } },
  'messages queued while Claude worked, and local commands': { route: 'tail', build: () => {
    const t = long(); t.turn('old'); t.compact(); t.user('Start');
    const use = t.use('q1', 'msg_q1');
    t.row('attachment', { attachment: { type: 'queued_command', prompt: 'And this too', commandMode: 'prompt', source_uuid: '00000000-0000-4000-8000-00000000abcd' } });
    t.result('q1', use); t.say('Both done');
    t.user('<local-command-caveat>Caveat</local-command-caveat>', { isMeta: true });
    t.user('<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args>sonnet</command-args>');
    t.user('<local-command-stdout>Set model to `sonnet (claude-next)`</local-command-stdout>');
    t.row('attachment', { attachment: { type: 'queued_command', prompt: 'Queued last', commandMode: 'prompt' } }); t.say('Done'); return t;
  } },
  'a turn taken back since the compaction': { route: 'tail', build: () => { const t = long(); t.turn('old'); t.compact(); const from = t.turn('a'); t.turn('dropped'); t.parent = from; t.turn('b'); return t; } },
  'gone back to before a compaction that kept messages': { route: 'file', build: () => { const t = long(); const from = t.turn('old'); t.turn('more'); t.bulk(66 * MiB); t.turn('late'); t.compact('messages', lastRows(t, 2)); t.turn('a'); t.parent = from; t.turn('b'); return t; } },
  'gone back to before a compaction': { route: 'file', build: () => { const t = long(); const from = t.turn('old'); t.compact(); t.turn('a'); t.parent = from; t.turn('b'); return t; } },
  'a kept message that is not in the file': { route: 'file', build: () => { const t = long(); t.turn('old'); t.compact('messages', ['00000000-0000-4000-8000-00000000dead', ...lastRows(t, 1)]); t.turn('a'); return t; } },
  'a kept message that an earlier compaction had dropped': { route: 'file', build: () => {
    const t = long(); t.turn('old'); const dropped = lastRows(t, 1); t.compact(); t.turn('a'); t.compact('messages', [...dropped, ...lastRows(t, 2)]);
    t.turn('b'); t.compact('segment', lastRows(t, 7)); t.turn('c'); return t;
  } },
  'the words of a compaction inside messages': { route: 'tail', build: () => { const t = long(); t.turn('old'); t.compact(); t.turn('a'); t.user('Explain {"type":"system","subtype":"compact_boundary"}'); t.say('It is `"compact_boundary"`'); return t; } },
  'a broken line, zero bytes and an empty line': { route: 'tail', build: () => {
    const t = long(); t.turn('old'); t.compact(); t.turn('a'); t.lines.push('{"type":"user","uuid":"half', '', 'null', '[]'); t.turn('b'); t.lines.push('\0\0\0' + t.lines.pop()); return t;
  } },
  'a compaction whose line is half written': { route: 'tail', build: () => { const t = long(); t.turn('old'); t.compact(); t.turn('a'); t.compact(); t.lines.pop(); return t.text().slice(0, -40); } },
};

describe('the first page of a long Claude conversation equals the SDK’s', () => {
  it('for every fixture, on every page', async () => {
    const seen: Record<Route, number> = { tail: 0, file: 0 };
    let messages = 0, pages = 0;
    for (const [name, { route, build }] of Object.entries(FIXTURES)) {
      const built = build();
      writeFileSync(file, typeof built === 'string' ? built : built.text());
      const result = await compare(name);
      expect(result.route, name).toBe(route);
      expect(result.messages, name).toBeGreaterThan(0);
      seen[result.route]++; messages += result.messages; pages += result.pages;
    }
    console.log(`[claude tail] ${Object.keys(FIXTURES).length} fixtures, ${messages} messages, ${pages} pages equal; from the tail ${seen.tail}, by the SDK ${seen.file}`);
    expect(seen.tail).toBeGreaterThan(15); expect(seen.file).toBeGreaterThan(4);
  }, 120_000);

  it('wherever a compaction lies against the 1 MiB pieces the SDK reads', async () => {
    let checked = 0;
    for (const kind of ['plain', 'messages'] as const) for (const shift of [-700, -500, -300, -100, -20, 0, 20]) {
      const t = new Transcript(); t.turn('old'); t.turn('kept');
      const head = Buffer.byteLength(t.text()), kept = lastRows(t, 3);
      const padding = JSON.stringify({ type: 'file-history-snapshot', snapshot: '' }).length + 1;
      t.lines.push(JSON.stringify({ type: 'file-history-snapshot', snapshot: 'x'.repeat(6 * MiB - head - padding + shift) }));
      expect(Buffer.byteLength(t.text())).toBe(6 * MiB + shift);
      t.compact(kind, kept); t.turn('a'); writeFileSync(file, t.text());
      expect((await compare(`${kind} at ${shift}`)).route).toBe('tail'); checked++;
    }
    console.log(`[claude tail] ${checked} positions around a piece border equal`);
    expect(checked).toBe(14);
  }, 60_000);

  it('for a file cut at every byte of its last lines, also when Claude Code goes on after the cut', async () => {
    const seen: Record<Route, number> = { tail: 0, file: 0 };
    for (const kind of ['plain', 'messages', 'segment'] as const) {
      const t = new Transcript(); t.turn('old'); t.turn('kept'); const kept = lastRows(t, 2);
      t.lines.unshift('x'.repeat(5 * MiB)); t.compact(kind, kept); t.user('Why 你好?'); t.say('Because');
      const text = Buffer.from(t.text()), last = Buffer.byteLength(t.lines.slice(-4).join('\n')) + 1;
      writeFileSync(file, text);
      // The bytes are the same everywhere; opening files is what Windows is slow at.
      for (let size = text.length; size >= text.length - last; size -= process.platform === 'win32' ? 16 : 1) {
        truncateSync(file, size);
        seen[await compareFirst(`${kind} cut at ${size - text.length}`)]++;
        if ((text.length - size) % 16) continue;
        appendFileSync(file, `${JSON.stringify({ parentUuid: t.parent, isSidechain: false, type: 'user', message: { role: 'user', content: 'Again' }, uuid: t.id(), sessionId: SESSION })}\n`);
        seen[await compareFirst(`${kind} continued after ${size - text.length}`)]++;
      }
    }
    console.log(`[claude tail] ${seen.tail + seen.file} cuts equal; from the tail ${seen.tail}, by the SDK ${seen.file}`);
    expect(seen.tail).toBeGreaterThan(process.platform === 'win32' ? 250 : 3_000);
  }, 240_000);

  it('for generated conversations', async () => {
    const seen: Record<Route, number> = { tail: 0, file: 0 }, seeds = Number(process.env.CLAWKET_TAIL_TEST_SEEDS) || 150;
    for (let seed = 1; seed <= seeds; seed++) {
      let state = seed;
      const random = () => { state = (state + 0x6D2B79F5) | 0; let x = Math.imul(state ^ (state >>> 15), 1 | state); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 2 ** 32; };
      const pick = (count: number) => Math.floor(random() * count);
      const t = new Transcript(), ends: string[] = []; let side: string | null = null;
      for (let step = 0; step < 25; step++) {
        const action = pick(12), name = `${seed}_${step}`;
        if (action < 4) ends.push(t.turn(name));
        else if (action === 4) t.compact();
        else if (action === 5) t.compact('messages', lastRows(t, 1 + pick(6)));
        else if (action === 6) t.compact('segment', lastRows(t, 1 + pick(6)));
        else if (action === 7) side = t.use(name, `msg_${name}`, { sidechain: true, parent: side });
        else if (action === 8) { t.user('<task-notification>done</task-notification>', { origin: { kind: 'task-notification' }, isMeta: pick(2) === 0 }); ends.push(t.say(`Woken ${name}`)); }
        else if (action === 9) {
          t.user(`Parallel ${name}`);
          const waiting: Array<{ call: string; uuid: string }> = [];
          const answer = () => { const { call, uuid } = waiting.splice(pick(waiting.length), 1)[0]!; t.result(call, uuid, 'done', { parent: uuid, aside: pick(3) > 0 }); };
          for (let n = 2 + pick(3); n > 0; n--) { const call = `${name}_${n}`; waiting.push({ call, uuid: t.use(call, `msg_${name}`) }); if (pick(3) === 0) answer(); }
          while (waiting.length) answer();
        } else if (action === 10 && ends.length && pick(3) === 0) t.parent = ends[pick(ends.length)]!;
        else t.row('attachment', { attachment: { type: 'queued_command', prompt: `Queued ${name}`, commandMode: 'prompt' } });
      }
      ends.push(t.turn(`${seed}_end`));
      // Decides at which row the readable part begins, also within a reply.
      t.lines.splice(pick(t.lines.length), 0, ...new Transcript().bulk((5 + pick(5)) * MiB).lines);
      const text = Buffer.from(t.text());
      writeFileSync(file, pick(4) ? text : text.subarray(0, text.length - pick(400)));
      seen[(await compare(`seed ${seed}`)).route]++;
    }
    console.log(`[claude tail] ${seeds} generated conversations equal; from the tail ${seen.tail}, by the SDK ${seen.file}`);
    expect(seen.tail).toBeGreaterThan(seeds / 3);
  }, 120_000 + (Number(process.env.CLAWKET_TAIL_TEST_SEEDS) || 0) * 200);
});

describe('a long Claude transcript that changes while it is read', () => {
  it('shows the conversation as it stood at some moment of the read', async () => {
    const t = long(); t.turn('old'); t.compact(); t.turn('a');
    const base = Buffer.from(t.text()), before = t.lines.length;
    for (let n = 0; n < 12; n++) t.turn(`grow${n}`);
    const pieces = t.lines.slice(before).flatMap(line => { const bytes = Buffer.from(`${line}\n`), half = bytes.length >> 1; return [bytes.subarray(0, half), bytes.subarray(half)]; });
    writeFileSync(file, base);
    let written = 0, writing = true;
    const writer = (async () => { for (const piece of pieces) { appendFileSync(file, piece); written++; await new Promise(resolve => setTimeout(resolve, 2)); } writing = false; })();
    const reads: Array<{ from: number; to: number; messages: SessionMessage[] }> = [];
    sdk.fileReads = 0;
    while (writing) { const from = written, messages = await claudeSessionMessages(SESSION, { dir: cwd, limit: LIMIT }); reads.push({ from, to: written, messages }); }
    await writer;
    expect(sdk.fileReads).toBe(0);
    const states: string[] = [];
    let size = base.length;
    for (let count = 0; count <= pieces.length; count++) {
      writeFileSync(file, Buffer.concat([base, ...pieces.slice(0, count)])); size = statSync(file).size;
      states.push(JSON.stringify(await sdk.read(SESSION, { dir: cwd, limit: LIMIT })));
    }
    for (const { from, to, messages } of reads) expect(states.slice(from, to + 1)).toContain(JSON.stringify(messages));
    console.log(`[claude tail] ${reads.length} reads while ${pieces.length} half lines were written, up to ${size} bytes`);
    expect(reads.length).toBeGreaterThan(3); expect(new Set(states).size).toBeGreaterThan(20);
  }, 60_000);

  it('reads it again when Claude Code took a message back meanwhile', async () => {
    const t = long(); t.turn('old'); t.compact(); t.turn('a');
    const shorter = Buffer.byteLength(t.text()); t.turn('withdrawn'); writeFileSync(file, t.text());
    sdk.arranging = () => { sdk.arranging = undefined; truncateSync(file, shorter); };
    sdk.fileReads = 0;
    const messages = await claudeSessionMessages(SESSION, { dir: cwd, limit: LIMIT });
    expect(sdk.fileReads).toBe(1);
    expect(messages).toStrictEqual(await sdk.read(SESSION, { dir: cwd, limit: LIMIT }));
    expect(JSON.stringify(messages)).not.toContain('withdrawn');
  });
});

describe('which transcript is read', () => {
  it('follows a linked project folder, applies the limit, and leaves every other place to the SDK', async () => {
    const t = long(); t.turn('old'); t.compact(); t.turn('a'); writeFileSync(file, t.text());
    const linked = join(root, 'linked'); symlinkSync(cwd, linked, 'junction');
    expect((await compare('linked folder', linked)).route).toBe('tail');
    expect(await claudeSessionMessages(SESSION, { dir: cwd, limit: 3 })).toStrictEqual(await sdk.read(SESSION, { dir: cwd, limit: 3 }));
    process.env.CLAUDE_CODE_PROJECT_DIR_NAME = 'elsewhere';
    try { expect((await compare('named folder')).route).toBe('file'); } finally { delete process.env.CLAUDE_CODE_PROJECT_DIR_NAME; }
    sdk.fileReads = 0;
    expect(await claudeSessionMessages('00000000-0000-4000-9000-000000000099', { dir: cwd })).toEqual([]);
    expect(await claudeSessionMessages('../outside', { dir: cwd })).toEqual([]);
    expect(sdk.fileReads).toBe(2);
  });

  it('stays quick however long the conversation is', async () => {
    // 200 MB was measured for the pull request with CLAWKET_TAIL_TEST_MB=200.
    const megabytes = Number(process.env.CLAWKET_TAIL_TEST_MB) || 48, t = new Transcript();
    for (let bytes = 0, n = 0; bytes < megabytes * 1e6; n++) {
      const from = t.lines.length; t.turn(`n${n}`, `  "line": "${n} – 输出 of a command",\n`.repeat(n % 7 ? 60 : 600));
      for (const line of t.lines.slice(from)) bytes += Buffer.byteLength(line);
      if (n % 80 === 79) t.compact('messages', lastRows(t, 5));
    }
    writeFileSync(file, t.text());
    const time = async (read: () => Promise<unknown>) => { const times = []; for (let n = 0; n < 3; n++) { const start = performance.now(); await read(); times.push(performance.now() - start); } return Math.round(times.sort((a, b) => a - b)[1]!); };
    const tail = await time(() => claudeHistoryPage(SESSION, cwd)), full = await time(() => claudeHistoryPage(SESSION, cwd, undefined, sdk.read));
    console.log(`[claude tail] first page of ${Math.round(readFileSync(file).length / 1e6)} MB: ${tail} ms from the tail, ${full} ms by the SDK`);
    expect((await compare('long')).route).toBe('tail');
    expect(tail).toBeLessThan(1_000);
  }, 120_000);
});
