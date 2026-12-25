import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { names, temporaryHome } from '../../test/home';
import { VersionedFile, readWhole, removeFile, replaceFile, type Format } from './files';

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  return { ...fs, readFileSync: vi.fn(fs.readFileSync), renameSync: vi.fn(fs.renameSync), rmSync: vi.fn(fs.rmSync) };
});
afterEach(() => vi.mocked(renameSync).mockClear());

const V1: Format = { v: 1, min: 1 };
const open = (home: string, format = V1) => new VersionedFile(join(home, 'a.json'), format, (data) => Array.isArray(data.list));
const put = (home: string, name: string, value: unknown) =>
  writeFileSync(join(home, name), typeof value === 'string' ? value : JSON.stringify(value));
const read = (home: string, name = 'a.json') => JSON.parse(readFileSync(join(home, name), 'utf8'));
const failure = (code: string) => Object.assign(new Error(code), { code });

describe('a file of the engine', () => {
  it('starts with nothing and is private, with a copy of what was written last', () => {
    const home = temporaryHome();
    const file = open(home);
    expect([file.data, file.from, file.troubles]).toEqual([undefined, 'nothing', []]);
    file.write({ list: [1] });
    file.write({ list: [2] });
    expect(names(home)).toEqual(['a.json', 'a.json.bak']);
    expect([read(home), read(home, 'a.json.bak')]).toEqual([{ list: [2], v: 1, min: 1 }, { list: [2], v: 1, min: 1 }]);
    if (process.platform !== 'win32') {
      expect(names(home).map((name) => statSync(join(home, name)).mode & 0o777)).toEqual([0o600, 0o600]);
    }
  });

  const damaged = {
    empty: '',
    truncated: '{"v":1,"min":1,"list":[1',
    'filled with zeros': '\0'.repeat(40),
    'not an object': '[1]',
    'without versions': { list: [1] },
    'with a version that is no number': { v: '1', min: 1, list: [1] },
    'without the part this engine needs': { v: 1, min: 1 },
  };
  it.each(Object.entries(damaged))('sets a file aside that is %s, and goes on with the copy', (_, content) => {
    const home = temporaryHome();
    open(home).write({ list: ['good'] });
    put(home, 'a.json', content);
    const file = open(home);
    expect([file.data?.list, file.from]).toEqual([['good'], 'backup']);
    const kept = names(home).find((name) => /^a\.json\.broken-\d+$/.test(name));
    expect(file.troubles).toEqual([{ file: 'a.json', what: 'broken', kept }]);
    expect(readFileSync(join(home, kept!), 'utf8')).toBe(typeof content === 'string' ? content : JSON.stringify(content));
    file.write({ list: ['next'] });
    expect(open(home).data?.list).toEqual(['next']);
  });

  it('goes on without the part when the copy is damaged too, and loses neither file', () => {
    const home = temporaryHome();
    put(home, 'a.json', 'one');
    put(home, 'a.json.bak', 'two');
    const file = open(home);
    expect([file.data, file.from, file.troubles.map(({ what }) => what)]).toEqual([undefined, 'nothing', ['broken', 'broken']]);
    expect(names(home).map((name) => readFileSync(join(home, name), 'utf8')).sort()).toEqual(['one', 'two']);
  });

  it('uses the copy when a crash fell between setting the damaged file aside and writing a new one', () => {
    const home = temporaryHome();
    put(home, 'a.json.bak', { v: 1, min: 1, list: [1] });
    expect(open(home).data?.list).toEqual([1]);
  });

  it('works on after a newer engine that says it may, and keeps what it does not know', () => {
    const home = temporaryHome();
    put(home, 'a.json', { v: 3, min: 1, list: [1], added: { later: true } });
    const file = open(home);
    expect(file.data?.list).toEqual([1]);
    file.write({ list: [2] });
    expect(read(home)).toEqual({ v: 3, min: 1, list: [2], added: { later: true } });
  });

  it('never opens or writes a file that needs a newer engine, not even when only the copy is left', () => {
    const newer = { v: 3, min: 2, list: [1] };
    for (const name of ['a.json', 'a.json.bak']) {
      const home = temporaryHome();
      put(home, name, newer);
      const file = open(home);
      expect([file.data, file.troubles]).toEqual([undefined, [{ file: 'a.json', what: 'newer' }]]);
      expect(() => file.write({ list: [] })).toThrow('newer engine');
      expect([names(home), read(home, name)]).toEqual([[name], newer]);
    }
  });

  it('reads the file of an older engine and raises its version with the next write', () => {
    const home = temporaryHome();
    open(home).write({ list: [1] });
    const file = open(home, { v: 2, min: 2 });
    expect(file.data?.list).toEqual([1]);
    file.write({ list: [1] });
    expect(read(home)).toEqual({ v: 2, min: 2, list: [1] });
  });

  it('keeps the old file when the disk refuses the new one, says so once, and recovers with the next write', () => {
    const home = temporaryHome();
    const file = open(home);
    file.write({ list: [1] });
    for (const _ of [1, 2]) {
      vi.mocked(renameSync).mockImplementationOnce(() => { throw failure('ENOSPC'); });
      expect(() => file.write({ list: [2] })).toThrow('ENOSPC');
    }
    expect(read(home).list).toEqual([1]);
    expect(file.troubles).toEqual([{ file: 'a.json', what: 'unsaved' }]);
    file.write({ list: [3] });
    expect([read(home).list, file.troubles]).toEqual([[3], []]);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('goes on with the copy when the file may not be read', () => {
    const home = temporaryHome();
    open(home).write({ list: [1] });
    chmodSync(join(home, 'a.json'), 0);
    expect(open(home).from).toBe('backup');
  });
});

describe('replacing a file', () => {
  it('tries again on Windows while another program holds the file, and nowhere else', () => {
    const home = temporaryHome();
    const swap = (platform: NodeJS.Platform, failures: string[]) => {
      put(home, 'new', 'new');
      put(home, 'old', 'old');
      vi.mocked(renameSync).mockClear();
      for (const code of failures) vi.mocked(renameSync).mockImplementationOnce(() => { throw failure(code); });
      try {
        replaceFile(join(home, 'new'), join(home, 'old'), platform);
      } catch (error) {
        vi.mocked(renameSync).mockReset();
        return (error as Error).message;
      }
      return [readFileSync(join(home, 'old'), 'utf8'), vi.mocked(renameSync).mock.calls.length];
    };
    expect(swap('win32', ['EPERM', 'EBUSY', 'EACCES'])).toEqual(['new', 4]);
    expect(swap('win32', ['ENOSPC'])).toBe('ENOSPC');
    expect(swap('linux', ['EPERM'])).toBe('EPERM');
  });

  it('is as patient with a file it reads, which would count as damaged otherwise', () => {
    const home = temporaryHome();
    put(home, 'held', 'whole');
    const holding = (code: string) => vi.mocked(readFileSync).mockImplementationOnce(() => { throw failure(code); });
    holding('EBUSY');
    holding('EPERM');
    expect(readWhole(join(home, 'held'), 'win32')).toBe('whole');
    holding('EACCES');
    expect(() => readWhole(join(home, 'held'), 'linux')).toThrow('EACCES');
    expect(() => readWhole(join(home, 'missing'), 'win32')).toThrow('ENOENT');
  });

  it('gives up after half a second', () => {
    const home = temporaryHome();
    mkdirSync(join(home, 'folder'));
    vi.mocked(renameSync).mockImplementation(() => { throw failure('EPERM'); });
    const start = Date.now();
    expect(() => replaceFile(join(home, 'a'), join(home, 'folder'), 'win32')).toThrow('EPERM');
    expect(Date.now() - start).toBeGreaterThan(400);
    vi.mocked(renameSync).mockReset();
  });
});

describe('removing a file', () => {
  it('waits on Windows for whoever holds it, and leaves it there rather than fail', () => {
    const home = temporaryHome();
    const remove = (platform: NodeJS.Platform, failures: number) => {
      put(home, 'old', 'old');
      vi.mocked(rmSync).mockClear();
      for (let n = 0; n < failures; n += 1) vi.mocked(rmSync).mockImplementationOnce(() => { throw failure('EBUSY'); });
      removeFile(join(home, 'old'), platform);
      return [existsSync(join(home, 'old')), vi.mocked(rmSync).mock.calls.length];
    };
    expect([remove('win32', 2), remove('win32', 21), remove('linux', 1), remove('linux', 0)]).toEqual([[false, 3], [true, 21], [true, 1], [false, 1]]);
    removeFile(join(home, 'never there'));
  });
});
