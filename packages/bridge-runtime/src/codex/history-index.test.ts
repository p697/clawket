import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import Module from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import * as zlib from 'node:zlib';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
/** Nothing writes in most of these tests, so the second look need not wait. */
const writer = vi.hoisted(() => ({ active: false }));
vi.mock('node:timers/promises', async importOriginal => { const real = await importOriginal<typeof import('node:timers/promises')>(); return { ...real, setTimeout: (ms: number) => real.setTimeout(writer.active ? ms : 0) }; });
import { indexedHistory, provenComplete, type IndexedHistory } from './history-index.js';

/**
 * Files and index in the shape Codex 0.177.4 and 0.180.0-alpha.5.1 left them in `history-index.integration.test.ts`:
 * the index has one state row per file, a file that continues another names it in its first record, and each file lies in
 * the folder of the day its ID was made, with that time in its name.
 */
const zstd = (data: Buffer) => (zlib as unknown as { zstdCompressSync(input: Buffer): Buffer }).zstdCompressSync(data);
let home = '', index = '', running: DatabaseSync | undefined, paths: Record<string, string>;
const states = new Map<string, number>();
type File = { id: string; path: string; size: number };

/** An ID made that many days after the first of December, as native makes them: it starts with its time. */
const made = (day = 0) => { const time = new Date(2026, 11, 1 + day, 10).getTime().toString(16).padStart(12, '0'); return `${time.slice(0, 8)}-${time.slice(8)}-7${randomUUID().slice(15)}`; };
/** Writes one file and indexes all of it. `continues` is the file it goes on from and how much of that it uses. */
function file(owner: string, options: { part?: string; continues?: { file: File; bytes: number }; from?: string; mode?: string; folder?: string } = {}): File {
  const { continues } = options, id = options.part ?? owner, day = String(new Date(parseInt(id.slice(0, 13).replace('-', ''), 16)).getDate()).padStart(2, '0');
  const folder = join(home, options.folder ?? `sessions/2026/12/${day}`), path = join(folder, `rollout-2026-12-${day}T10-00-00-${owner}${options.part ? `_${options.part}` : ''}.jsonl`);
  mkdirSync(folder, { recursive: true });
  const text = [{ ordinal: 0, type: 'session_meta', payload: { id: owner, cwd: home, history_mode: options.mode ?? 'paginated', base_instructions: '指令'.repeat(9_000),
    ...(options.from ? { forked_from_id: options.from } : {}), ...(continues ? { history_base: { thread_id: continues.file.id, end_ordinal_exclusive: 9, end_byte_offset: continues.bytes } } : {}) } },
  ...['One', 'Two', 'Three'].map((text, at) => ({ ordinal: at + 1, type: 'event_msg', payload: { type: 'agent_message', text: `${text} 好 ${randomUUID()}` } }))].map(row => `${JSON.stringify(row)}\n`).join('');
  writeFileSync(path, text);
  const size = Buffer.byteLength(text); states.set(id, size); paths[owner] = path;
  return { id, path, size };
}
/** Leaves the index the way native does: with its log beside it while a process has it open. */
function build(whileRunning = true, change: (db: DatabaseSync) => void = () => {}): void {
  running?.close(); running = undefined;
  for (const suffix of ['', '-wal', '-shm']) rmSync(index + suffix, { force: true });
  const db = new DatabaseSync(index);
  db.exec('PRAGMA journal_mode = WAL; CREATE TABLE thread_history_projection_state (thread_id TEXT PRIMARY KEY, next_rollout_byte_offset INTEGER NOT NULL, next_rollout_ordinal INTEGER NOT NULL)');
  for (const [id, bytes] of states) db.prepare('INSERT INTO thread_history_projection_state VALUES (?, ?, 4)').run(id, bytes);
  change(db);
  if (whileRunning) running = db; else db.close();
}
const covered = (id: string, bytes?: number) => bytes === undefined ? running!.prepare('DELETE FROM thread_history_projection_state WHERE thread_id = ?').run(id)
  : running!.prepare('UPDATE thread_history_projection_state SET next_rollout_byte_offset = ? WHERE thread_id = ?').run(bytes, id);
/** `short`: the newest file lacks something, `gap`: an earlier one does. `one file`: nothing about the index, but that no other file belongs to it. */
const said: Array<[string, IndexedHistory]> = [['complete', { newest: true, earlier: true }], ['short', { newest: false, earlier: true }], ['gap', { newest: true, earlier: false }],
  ['short and a gap', { newest: false, earlier: false }], ['one file', { earlier: true }], ['unknown', {}]];
const proof = async (threadId: string) => { const found = await indexedHistory({ id: threadId, path: paths[threadId]! }, { CODEX_HOME: home });
  const word = said.find(([, meaning]) => isDeepStrictEqual(meaning, found))?.[0]; expect(provenComplete(found)).toBe(word === 'complete'); return word; };
const pack = (path: string) => { writeFileSync(`${path}.zst`, zstd(readFileSync(path))); rmSync(path); };

beforeEach(() => {
  home = realpathSync.native(mkdtempSync(join(tmpdir(), 'clawket-codex-index-'))); index = join(home, 'thread_history_1.sqlite'); paths = {}; states.clear(); writer.active = false;
});
afterEach(() => { vi.restoreAllMocks(); running?.close(); running = undefined; rmSync(home, { recursive: true, force: true }); });

it.each([['after Codex has stopped', false], ['while Codex runs', true]])('proves a conversation complete %s, and leaves nothing in its folder', async (_when, open) => {
  const id = made(), { path } = file(id); build(open);
  const before = readdirSync(home).sort(), stamps = [index, path].map(name => statSync(name).mtimeMs);
  expect(await proof(id)).toBe('complete');
  expect(readdirSync(home).sort()).toEqual(before); expect([index, path].map(name => statSync(name).mtimeMs)).toEqual(stamps);
});

it('is never fooled by a file cut or grown by any number of bytes, plain or packed', async () => {
  const id = made(), { path, size } = file(id), text = readFileSync(path); build();
  let checked = 0;
  const wrong = async (label: string) => { expect(await proof(id), label).not.toBe('complete'); checked++; };
  // Every byte of the last two records.
  const from = text.lastIndexOf(10, text.lastIndexOf(10, size - 2) - 1) + 1;
  for (let bytes = size - 1; bytes >= from; bytes--) { truncateSync(path, bytes); await wrong(`cut at ${bytes}`); }
  writeFileSync(path, text); expect(await proof(id)).toBe('complete');
  for (let extra = 1; extra <= 200; extra++) { appendFileSync(path, '{'); expect(await proof(id), `grown by ${extra}`).toBe('short'); checked++; }
  writeFileSync(path, text); pack(path); expect(await proof(id)).toBe('complete');
  const packed = readFileSync(`${path}.zst`);
  for (let bytes = packed.length - 1; bytes >= 0; bytes--) { truncateSync(`${path}.zst`, bytes); await wrong(`packed, cut at ${bytes}`); }
  writeFileSync(`${path}.zst`, Buffer.concat([packed, packed])); await wrong('packed twice');
  writeFileSync(`${path}.zst`, zstd(text.subarray(0, -1))); await wrong('packed one byte short');
  writeFileSync(`${path}.zst`, zstd(Buffer.concat([text, Buffer.from('{')]))); expect(await proof(id)).toBe('short');
  console.log(`[codex index] ${checked} incomplete files, none called complete`);
  expect(checked).toBeGreaterThan(600);
}, 60_000);

it('knows a conversation that was never indexed, or lacks its last turn', async () => {
  const id = made(), { size } = file(id); build();
  covered(id, size - 120); expect(await proof(id)).toBe('short');
  covered(id); expect(await proof(id)).toBe('short');
});

it('waits for a process that has written to the file and not yet to the index', async () => {
  const id = made(), { path, size } = file(id); build(); appendFileSync(path, '{"one":"more"}\n');
  writer.active = true; const asked = proof(id); setTimeout(() => covered(id, size + 15), 5); expect(await asked).toBe('complete');
});

it('reads both layouts Codex uses', async () => {
  const id = made(); file(id); build(true, db => db.exec('ALTER TABLE thread_history_projection_state ADD COLUMN items_revision TEXT; ALTER TABLE thread_history_projection_state ADD COLUMN items_revision_byte_offset INTEGER'));
  expect(await proof(id)).toBe('complete');
});

it.each([['plain', false], ['packed', true]])('asks for every file of a split conversation, %s', async (_how, packed) => {
  // Taken back twice, days apart: the newest file goes on from the middle of the second, that one from the middle of the first.
  const id = made(), first = file(id), second = file(id, { part: made(3), continues: { file: first, bytes: first.size - 100 } });
  const newest = file(id, { part: made(9), continues: { file: second, bytes: second.size - 100 } }); build();
  if (packed) for (const { path } of [first, second, newest]) pack(path);
  expect(await proof(id)).toBe('complete');
  // What was taken back need not be indexed, but everything before it.
  for (const part of [first, second]) {
    covered(part.id, part.size - 100); expect(await proof(id)).toBe('complete');
    covered(part.id, part.size - 101); expect(await proof(id)).toBe('gap');
    covered(part.id); expect(await proof(id)).toBe('gap');
    running!.prepare('INSERT INTO thread_history_projection_state VALUES (?, ?, 4)').run(part.id, part.size); expect(await proof(id)).toBe('complete');
  }
  covered(newest.id, newest.size - 1); expect(await proof(id)).toBe('short'); covered(second.id); expect(await proof(id)).toBe('short and a gap');
  // An index nobody can read: other files belong to it, so that nothing can be said about any of them.
  build(true, db => db.exec('ALTER TABLE thread_history_projection_state ADD COLUMN revision INTEGER')); expect(await proof(id)).toBe('unknown');
  build(); expect(await proof(id)).toBe('complete'); rmSync(packed ? `${first.path}.zst` : first.path); expect(await proof(id)).toBe('unknown');
});

it('asks for the conversation a branch was made from, wherever that lies and went on', async () => {
  const source = made(), first = file(source, { folder: 'archived_sessions' }), later = file(source, { part: made(2), continues: { file: first, bytes: 50 } });
  const branch = made(4), again = made(5), far = made(6);
  file(branch, { from: source, continues: { file: first, bytes: first.size } }); const second = file(again, { from: source, continues: { file: later, bytes: later.size } });
  // Made from a branch, but from before that began.
  file(far, { from: again, continues: { file: later, bytes: 60 } }); build();
  for (const id of [branch, again, far]) expect(await proof(id)).toBe('complete');
  covered(second.id); expect(await proof(far)).toBe('complete');
  covered(first.id, 49); for (const id of [branch, far]) expect(await proof(id)).toBe('gap');
  // Made while the computer was in another time zone.
  covered(first.id, first.size); const elsewhere = join(home, 'sessions/2026/12/02'); mkdirSync(elsewhere, { recursive: true }); renameSync(later.path, join(elsewhere, basename(later.path)));
  expect(await proof(far)).toBe('complete');
  rmSync(first.path); for (const id of [branch, far]) expect(await proof(id)).toBe('unknown');
});

it('says nothing about whatever it cannot read for certain', async () => {
  const id = made(24), { path, size } = file(id), text = readFileSync(path), outside = join(home, 'other', basename(path));
  // The file itself still says that it is the whole conversation, unless that cannot be read either.
  const cases: Record<'one file' | 'unknown', Record<string, () => void>> = { 'one file': {
    'no index': () => { running!.close(); running = undefined; rmSync(index); },
    'a log without its shared memory': () => { build(false); writeFileSync(`${index}-wal`, ''); },
    'an index another process keeps to itself': () => { build(true, db => db.exec('PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT')); if (process.platform !== 'win32') rmSync(`${index}-shm`, { force: true }); },
    'a layout with one more column': () => running!.exec('ALTER TABLE thread_history_projection_state ADD COLUMN revision INTEGER'),
    'a layout without the table': () => running!.exec('ALTER TABLE thread_history_projection_state RENAME TO projection'),
    'a damaged index': () => { build(false); writeFileSync(index, 'not a database'); },
    'an index ahead of the file': () => covered(id, size + 1),
    'an older kind of conversation': () => { file(id, { mode: 'legacy' }); },
    'a file with a second name': () => linkSync(path, join(home, 'second')),
    'a Node.js without SQLite': () => {
      const load = (Module as any)._load;
      vi.spyOn(Module as any, '_load').mockImplementation((...args: any[]) => { if (args[0] === 'node:sqlite') throw new Error('No such built-in module'); return load(...args); });
    },
  }, unknown: {
    'a kind of conversation nobody knows': () => { file(id, { mode: 'other' }); },
    'a first record of another conversation': () => writeFileSync(path, text.toString().replace(id, made())),
    'no first record': () => writeFileSync(path, 'x'.repeat(size)),
    'a conversation without a file': () => rmSync(path),
    'a path that is not of this conversation': () => { paths[id] = file(made(24)).path; },
    'a file linked from elsewhere': () => { renameSync(path, join(home, 'elsewhere')); symlinkSync(join(home, 'elsewhere'), path); },
    'a file outside the conversation folders': () => { mkdirSync(join(home, 'other')); renameSync(path, outside); paths[id] = outside; },
    'files that continue each other': () => { const part = made(24), other = { id: part, path: '', size }; file(id, { continues: { file: other, bytes: 1 } });
      file(id, { part, continues: { file: { id, path, size }, bytes: 1 } }); },
  } };
  let checked = 0;
  for (const [expected, group] of Object.entries(cases)) for (const [name, arrange] of Object.entries(group)) {
    rmSync(join(home, 'sessions'), { recursive: true }); mkdirSync(join(home, 'sessions/2026/12/25'), { recursive: true });
    writeFileSync(path, text); paths[id] = path; states.set(id, size); build();
    expect(await proof(id), `before: ${name}`).toBe('complete');
    arrange(); expect(await proof(id), name).toBe(expected); checked++;
    vi.restoreAllMocks();
  }
  console.log(`[codex index] ${checked} unreadable states, none called complete`);
  expect(existsSync(home)).toBe(true);
});
