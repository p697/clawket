import { type Img, type Source, type UiHost } from '@clawket/inbox';
import { describe, expect, it, vi } from 'vitest';
import { Copies, FAR, read } from '../../src/files/fetch';
import { save } from '../../src/files/save';

const source = (bytes: Source['bytes']) => ({ id: 'desk', bytes }) as Source;
const file: Img = { name: 'notes.txt', image: false, ref: 'file/notes', size: 1600001 };
const load = (from: Source, item = file) => read(from, item, false, true, vi.fn(), () => false);

describe('a file from a conversation', () => {
  it('has three requests in flight, returns the parts in order and asks only for the last byte at the end', async () => {
    let inFlight = 0;
    let max = 0;
    const history: number[] = [];
    const from = source(async (_, part) => {
      if (!part || part === 'small') throw Error();
      const { at, n } = part;
      history.push(n);
      max = Math.max(++inFlight, max);
      await Promise.resolve();
      inFlight--;
      return { data: new Uint8Array(n).fill(at / 400000), size: file.size };
    });
    const result = await load(from);
    expect(result.size).toBe(file.size);
    expect(max).toBe(3);
    expect(history).toEqual([400000, 400000, 400000, 400000, 1]);
    expect(new Uint8Array(await result.slice(-2).arrayBuffer())).toEqual(new Uint8Array([3, 4]));
  });
  it('stays inside the phone bridge range for existing connections', async () => {
    const parts: number[] = [];
    const from = source(async (_, part) => {
      if (!part || part === 'small') throw Error();
      parts.push(part.n);
      return { data: new Uint8Array(part.n), size: 300000 };
    });
    const result = await load({ ...from, kind: 'connection' }, { ...file, size: 300000 });
    expect(result.size).toBe(300000);
    expect(parts).toEqual([262144, 37856]);
  });
  it('does not ask about a blocked, missing or oversized file', async () => {
    const bytes = vi.fn();
    for (const gone of ['gone', 'blocked', 'secret'] as const) {
      await expect(load(source(bytes), { ...file, gone })).rejects.toMatchObject({ why: { say: `file.${gone}` } });
    }
    await expect(load(source(bytes), { ...file, size: FAR + 1 })).rejects.toMatchObject({ why: { say: 'file.large' } });
    expect(bytes).not.toHaveBeenCalled();
  });
  it('refuses a changed or partial file, a lost connection and an answer after leaving', async () => {
    await expect(load(source(async () => ({ data: new Uint8Array(1), size: 5 })))).rejects.toMatchObject({ why: { say: 'file.changed' } });
    await expect(load(source(async () => ({ data: new Uint8Array(0), size: file.size })))).rejects.toMatchObject({ why: { say: 'file.failed' } });
    await expect(load(source(async (_, part) => {
      if (!part || part === 'small' || part.at === 400000) throw Error('away');
      return { data: new Uint8Array(part.n), size: file.size };
    }))).rejects.toThrow('away');
    const copies = new Copies(source(async () => ({ data: new Uint8Array(5) })), false);
    const loading = copies.use({ ...file, size: 5 }, false).loaded;
    copies.clear();
    await expect(loading).rejects.toMatchObject({ why: { say: 'file.failed' } });
  });
  it('reuses the small picture only for the same source, then releases both sizes', async () => {
    const check = vi.spyOn(URL, 'revokeObjectURL');
    try {
      const from = () => new Copies(source(async () => ({ data: new Uint8Array(5) })), false);
      const a = from(), b = from();
      const img = { ...file, size: 5 };
      const first = a.use(img, true), second = a.use(img, true);
      expect(await second.loaded).toBe(await first.loaded);
      first.release();
      await Promise.resolve();
      expect(check).not.toHaveBeenCalled();
      expect(await b.use(img, true).loaded).not.toBe(await second.loaded);
      const full = a.use(img, false);
      expect(await full.loaded).not.toBe(await second.loaded);
      full.release();
      await Promise.resolve();
      expect(check).toHaveBeenCalledTimes(1);
      first.release();
      a.clear();
      b.clear();
      await Promise.resolve();
      expect(check).toHaveBeenCalledTimes(3);
    } finally {
      check.mockRestore();
    }
  });
  it('hands the phone ordered pieces with byte positions and one final action', async () => {
    const ask = vi.fn().mockResolvedValue(true);
    const shell = { kind: 'phone', ask } as unknown as UiHost;
    const blob = new Blob([new Uint8Array(600000)], { type: 'image/png' });
    await save(shell, 'menu.png', { blob, url: '' }, 'save');
    expect(ask.mock.calls.map(([message]) => [message.at, atob(message.data).length, message.more])).toEqual([
      [0, 261120, true], [261120, 261120, true], [522240, 77760, false],
    ]);
    expect(new Set(ask.mock.calls.map(([message]) => message.id)).size).toBe(1);
  });
});
