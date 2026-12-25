import { appendFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as zlib from 'node:zlib';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { codexHistoryHead, codexHistoryIndexed } from './history-tail.js';

/** Recorded from Codex 0.177.4 with a mock model by `history-tail.integration.test.ts`: its index, and its own answers. */
const recording = JSON.parse(readFileSync(new URL('../../../../tests/fixtures/codex/history-index.json', import.meta.url), 'utf8')) as {
  codex: string; threadId: string; name: string; tables: Record<string, Array<Record<string, string | number | null>>>;
  native: { page: { data: any[]; nextCursor: string }; turns: any[] };
};
const covered = recording.tables.thread_history_projection_state[0].next_rollout_byte_offset as number;
const expected = {
  nextCursor: recording.native.page.nextCursor,
  data: recording.native.page.data.map(({ turnId, startedAtMs, completedAtMs, item: { startedAtMs: _, completedAtMs: __, ...item } }) => ({ turnId, item, startedAtMs, completedAtMs })),
  turns: new Map([...new Set(recording.native.page.data.map(row => row.turnId))].map(id => {
    const { status, error, startedAt, completedAt } = recording.native.turns.find(turn => turn.id === id);
    return [id, { id, status, error, startedAt, completedAt }];
  })),
};
const zstd = (zlib as unknown as { zstdCompressSync: (data: Buffer) => Buffer }).zstdCompressSync;

let home = '', index = '', path = '', open: DatabaseSync | undefined;
const thread = () => ({ id: recording.threadId, path });
const head = () => codexHistoryHead(thread(), 32, { CODEX_HOME: home });
/** Writes the recorded index the way native leaves it: with its log beside it while a process has it open. */
function build(change: (db: DatabaseSync) => void = () => {}, running = false): void {
  open?.close(); open = undefined;
  for (const suffix of ['', '-wal', '-shm']) rmSync(index + suffix, { force: true });
  const db = new DatabaseSync(index); db.exec('PRAGMA journal_mode = WAL');
  for (const [table, rows] of Object.entries(recording.tables)) {
    const columns = Object.keys(rows[0]);
    db.exec(`CREATE TABLE ${table} (${columns.join(', ')})`);
    const insert = db.prepare(`INSERT INTO ${table} VALUES (${columns.map(() => '?').join(', ')})`);
    for (const row of rows) insert.run(...columns.map(column => row[column]));
  }
  change(db);
  if (running) open = db; else db.close();
}
beforeEach(() => {
  home = realpathSync.native(mkdtempSync(join(tmpdir(), 'clawket-codex-tail-'))); index = join(home, 'thread_history_1.sqlite');
  mkdirSync(join(home, 'sessions')); path = join(home, 'sessions', recording.name);
  // Only its length counts: the index says how much of the file it covers.
  writeFileSync(path, `${'x'.repeat(covered - 1)}\n`);
});
afterEach(() => { open?.close(); open = undefined; rmSync(home, { recursive: true, force: true }); });

it.each([['after Codex has stopped', false], ['while Codex runs', true]])('equals native’s recorded answer %s, and adds nothing to its folder', async (_when, running) => {
  build(undefined, running);
  const before = readdirSync(home).sort(), stamp = statSync(index).mtimeMs;
  expect(expected.data).toHaveLength(32); expect([...expected.turns.values()].map(turn => turn.status)).toEqual(expect.arrayContaining(['completed', 'failed', 'interrupted']));
  expect(await head()).toStrictEqual(expected);
  expect(await codexHistoryIndexed(thread(), { CODEX_HOME: home })).toBe(true);
  expect(readdirSync(home).sort()).toEqual(before); expect(statSync(index).mtimeMs).toBe(stamp);
  console.log(`[codex tail] ${expected.data.length} rows of ${expected.turns.size} turns equal native ${recording.codex}`);
});

it('has no older page to offer when everything fits', async () => {
  build();
  const total = recording.tables.thread_items.length;
  for (const [limit, more] of [[total - 1, true], [total, false], [total + 1, false]] as const) {
    const page = (await codexHistoryHead(thread(), limit, { CODEX_HOME: home }))!;
    expect(page.data).toHaveLength(Math.min(limit, total)); expect(page.nextCursor !== null).toBe(more);
  }
});

it('declines a file cut or grown by any number of bytes, plain and packed', async () => {
  build(undefined, true);
  let declined = 0;
  const refuse = async (label: string) => { expect(await head(), label).toBeUndefined(); expect(await codexHistoryIndexed(thread(), { CODEX_HOME: home }), label).toBe(false); declined++; };
  for (let size = covered - 1; size >= covered - 400; size--) { truncateSync(path, size); await refuse(`cut at ${size}`); }
  writeFileSync(path, `${'x'.repeat(covered - 1)}\n`); expect(await head()).toStrictEqual(expected);
  for (let extra = 1; extra <= 400; extra++) { appendFileSync(path, '{'); await refuse(`grown by ${extra}`); }
  const packed = zstd(Buffer.from(`${'x'.repeat(covered - 1)}\n`)); rmSync(path);
  writeFileSync(`${path}.zst`, packed); expect(await head()).toStrictEqual(expected);
  for (let size = packed.length - 1; size >= 0; size--) { truncateSync(`${path}.zst`, size); await refuse(`packed, cut at ${size}`); }
  writeFileSync(`${path}.zst`, zstd(Buffer.from('x'.repeat(covered - 1)))); await refuse('packed one byte short');
  console.log(`[codex tail] ${declined} incomplete files declined`);
  expect(declined).toBeGreaterThan(800);
});

it('sees a finished turn that native recorded in the index and the file together', async () => {
  build(undefined, true);
  const text = JSON.stringify({ type: 'agentMessage', id: 'new', text: 'Newer' });
  open!.prepare('INSERT INTO thread_items (thread_id, turn_id, item_id, rollout_ordinal, item_json, started_at_ms, completed_at_ms) VALUES (?, ?, ?, ?, ?, 1, 2)')
    .run(recording.threadId, expected.data[0].turnId, 'new', 9_999, text);
  open!.exec(`UPDATE thread_history_projection_state SET next_rollout_byte_offset = ${covered + 10}`);
  expect(await head()).toBeUndefined();
  appendFileSync(path, 'x'.repeat(10));
  expect((await head())!.data.map(row => row.item.id)).toEqual(['new', ...expected.data.slice(0, 31).map(row => row.item.id)]);
});

it('declines whatever it cannot prove', async () => {
  const cases: Record<string, () => void> = {
    'no index': () => { build(); rmSync(index); },
    'a log without its shared memory': () => { build(); writeFileSync(`${index}-wal`, ''); },
    'a conversation the index does not know': () => build(db => db.exec('DELETE FROM thread_history_projection_state')),
    'a row without its turn': () => build(db => db.exec(`DELETE FROM thread_turns WHERE turn_id = '${expected.data[0].turnId}'`)),
    'a damaged index': () => { build(); writeFileSync(index, 'not a database'); },
    'a page larger than native sends': () => build(db => db.exec(`UPDATE thread_items SET item_json = '"${'x'.repeat(1024 * 1024)}"'`)),
    'a file linked from elsewhere': () => { build(); renameSync(path, join(home, 'elsewhere')); symlinkSync(join(home, 'elsewhere'), path); },
    'a file with a second name': () => { build(); linkSync(path, join(home, 'second')); },
    'a file outside the conversation folders': () => { build(); mkdirSync(join(home, 'other')); renameSync(path, join(home, 'other', recording.name)); path = join(home, 'other', recording.name); },
    'one file of several': () => { build(); const split = path.replace('.jsonl', '_00000000-0000-4000-8000-000000000001.jsonl'); renameSync(path, split); path = split; },
  };
  const original = path;
  for (const [name, arrange] of Object.entries(cases)) {
    path = original; rmSync(join(home, 'sessions'), { recursive: true }); mkdirSync(join(home, 'sessions')); writeFileSync(path, `${'x'.repeat(covered - 1)}\n`);
    build(); expect(await head(), `before ${name}`).toStrictEqual(expected);
    arrange(); expect(await head(), name).toBeUndefined();
  }
  console.log(`[codex tail] ${Object.keys(cases).length} unprovable states declined`);
  expect(existsSync(home)).toBe(true);
});

it('reads no page from an index layout nobody has compared, but still knows whether it is complete', async () => {
  build(db => db.exec('UPDATE _sqlx_migrations SET version = version + 100'));
  expect(await head()).toBeUndefined();
  expect(await codexHistoryIndexed(thread(), { CODEX_HOME: home })).toBe(true);
});
