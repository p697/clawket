import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { ClaudeStore } from './store.js';
const cleanups: (() => void)[] = [];
afterEach(() => { for (const close of cleanups.splice(0).reverse()) close(); });
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'clawket-claude-store-')); cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const scope = { project: dir, device: false };
  const open = () => { const store = new ClaudeStore(dir, scope); cleanups.push(() => store.close()); return store; };
  return { dir, scope, open };
}
describe('Claude durable metadata ownership', () => {
  it('retains observed models separately from explicit launch pins and rejects malformed observations', () => {
    const { dir, open } = fixture(); const store = open();
    store.records.push({ key: randomUUID(), cwd: dir, title: '', createdAt: 1, observedModel: 'claude-observed', fingerprints: {} });
    store.save(); store.close(); const restored = open();
    expect(restored.records[0].observedModel).toBe('claude-observed');
    expect(restored.records[0].model).toBeUndefined();
    restored.records[0].observedModel = '';
    expect(() => restored.save()).toThrow('Invalid Claude index');
  });
  it('rejects a second live writer and preserves accepted message identities across restart', () => {
    const { dir, open } = fixture(); const store = open();
    store.records.push({ key: randomUUID(), cwd: dir, title: 'QA', createdAt: 1, fingerprints: {
      ['a'.repeat(64)]: { hash: 'b'.repeat(64), runId: randomUUID(), clientKey: 'retry-key' },
    } }); store.save();
    expect(() => open()).toThrow('already has');
    const expected = structuredClone(store.records); store.close();
    expect(open().records).toEqual(expected);
  });
  it('rejects corrupt state without replacing it or stranding an owner lock', () => {
    const { dir, open } = fixture(); writeFileSync(join(dir, 'sessions.json'), '{broken');
    expect(() => open()).toThrow();
    expect(readFileSync(join(dir, 'sessions.json'), 'utf8')).toBe('{broken');
    rmSync(join(dir, 'sessions.json'));
    expect(open().records).toEqual([]);
  });
  it('never follows an index symlink or silently widens the recorded scope', () => {
    const { dir, scope, open } = fixture(); const target = join(dir, 'external.json');
    writeFileSync(target, JSON.stringify({ version: 1, ...scope, sessions: [] }));
    symlinkSync(target, join(dir, 'sessions.json'));
    expect(() => open()).toThrow('index file');
    rmSync(join(dir, 'sessions.json'));
    writeFileSync(join(dir, 'sessions.json'), JSON.stringify({ version: 1, ...scope, device: true, sessions: [] }));
    expect(() => open()).toThrow('scope');
  });
  it('remembers conversations removed on the phone, reads an index written before that existed, and rejects malformed entries', () => {
    const { dir, open } = fixture(); const store = open(); const nativeId = randomUUID();
    store.save();
    expect(JSON.parse(readFileSync(join(dir, 'sessions.json'), 'utf8')).hidden).toBeUndefined();
    store.close(); const earlier = open(); expect(earlier.hidden).toEqual([]);
    earlier.hidden.push(nativeId); earlier.save(); earlier.close();
    const restored = open(); expect(restored.hidden).toEqual([nativeId]);
    restored.hidden.push('not-a-native-id'); expect(() => restored.save()).toThrow('Invalid Claude index');
    restored.hidden = [nativeId, nativeId]; expect(() => restored.save()).toThrow('Invalid Claude index');
    // The oldest entries give way; the index stays bounded.
    restored.hidden = Array.from({ length: 2_001 }, () => randomUUID()); const newest = restored.hidden.at(-1), oldest = restored.hidden[0];
    restored.save(); restored.close();
    const bounded = open(); expect(bounded.hidden).toHaveLength(2_000); expect(bounded.hidden.at(-1)).toBe(newest); expect(bounded.hidden).not.toContain(oldest);
  });
  it('persists a continued native identity and rejects a mismatched public mapping', () => {
    const { dir, open } = fixture(); const store = open(); const nativeId = randomUUID();
    const key = `native:${createHash('sha256').update(nativeId).digest('hex').slice(0, 32)}`;
    store.records.push({ key, nativeId, imported: true, materialized: true, cwd: dir, title: 'Original', createdAt: 1, fingerprints: {} });
    store.save(); store.close(); const restored = open();
    expect(restored.records[0]).toMatchObject({ key, nativeId, imported: true });
    restored.records[0].key = 'native:' + 'a'.repeat(32);
    expect(() => restored.save()).toThrow('Invalid Claude index');
  });
  it('keeps a thinking level and the choice of the next message, and refuses anything else in their place', () => {
    const { dir, open } = fixture(); const store = open();
    store.records.push({ key: randomUUID(), cwd: dir, title: '', createdAt: 1, model: 'opus', effort: 'low', next: { model: 'haiku', effort: null }, fingerprints: {} });
    store.save(); store.close(); const [record] = open().records;
    expect(record).toMatchObject({ effort: 'low', next: { model: 'haiku', effort: null } });
    // Null is a choice of its own, not the same as none.
    const other = new ClaudeStore(join(dir, 'other'), { project: dir, device: false }); other.records = [{ ...record, effort: null }]; other.save(); other.close();
    const reread = new ClaudeStore(join(dir, 'other'), { project: dir, device: false }); cleanups.push(() => reread.close()); expect(reread.records[0].effort).toBeNull();
    const wrong = [{ effort: '' }, { effort: 'Very high' }, { effort: 5 }, { next: [] }, { next: 'low' }, { next: { effort: 5 } }, { next: { model: 5 } }];
    const later = new ClaudeStore(join(dir, 'later'), { project: dir, device: false }); cleanups.push(() => later.close());
    for (const fields of wrong) { later.records = [{ ...record, ...fields } as any]; expect(() => later.save(), JSON.stringify(fields)).toThrow('Invalid Claude index'); }
  });
  it('holds 500 conversations, or as many as it was opened for', () => {
    const { dir, scope, open } = fixture();
    const rows = (count: number) => Array.from({ length: count }, () => ({ key: randomUUID(), cwd: dir, title: '', createdAt: 1, fingerprints: {} }));
    const usual = open(); usual.records = rows(500); usual.save(); usual.records = rows(501); expect(() => usual.save()).toThrow('Invalid Claude index'); usual.close();
    const large = () => { const store = new ClaudeStore(dir, scope, 5_000); cleanups.push(() => store.close()); return store; };
    const store = large(); expect(store.records).toHaveLength(500); store.records = rows(5_000); store.save(); store.close();
    const again = large(); expect(again.records).toHaveLength(5_000); again.close();
    // A Bridge that keeps 500 does not cut the list of another one short.
    expect(() => open()).toThrow('Invalid Claude index');
  });
});
