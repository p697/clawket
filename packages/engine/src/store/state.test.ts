import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { temporaryHome } from '../../test/home';
import { State } from './state';

const read = (home: string) => JSON.parse(readFileSync(join(home, 'state.json'), 'utf8'));
afterEach(() => vi.useRealTimers());

describe('what the engine remembers', () => {
  it('gathers changes for a moment, writes them once and reads them back', () => {
    vi.useFakeTimers();
    const home = temporaryHome();
    const state = new State(home);
    expect(state.now).toMatchObject({ since: 0, onboarded: false, pins: [], hidden: [] });
    state.set({ pins: ['codex:a'] });
    state.set({ read: { 'codex:a': 5 }, onboarded: true });
    expect(() => read(home)).toThrow('ENOENT');
    vi.advanceTimersByTime(200);
    expect(read(home)).toMatchObject({ v: 2, min: 1, pins: ['codex:a'], read: { 'codex:a': 5 }, onboarded: true });
    expect(new State(home).now).toEqual(state.now);
  });

  it('writes at once when the engine ends, nothing when nothing changed, and nothing afterwards', () => {
    vi.useFakeTimers();
    const home = temporaryHome();
    new State(home).end();
    expect(() => read(home)).toThrow('ENOENT');
    const state = new State(home);
    state.set({ hidden: ['pi'] });
    state.end();
    expect(read(home).hidden).toEqual(['pi']);
    state.set({ hidden: [] });
    vi.advanceTimersByTime(200);
    expect(read(home).hidden).toEqual(['pi']);
  });

  it('keeps the old list when an engine starts for the first time with local removal', () => {
    const home = temporaryHome();
    writeFileSync(join(home, 'state.json'), JSON.stringify({ v: 1, min: 1, archived: ['a'], pins: ['b'], read: { a: 5 } }));
    const state = new State(home);
    expect(state.now).toMatchObject({ archived: ['a'], pins: ['b'], read: { a: 5 }, removed: {} });
    state.set({ removed: { c: 7 } });
    state.end();
    expect(read(home)).toMatchObject({ v: 2, min: 1, archived: ['a'], pins: ['b'], read: { a: 5 }, removed: { c: 7 } });
  });

  it('drops only what cannot be used, and keeps fields of a newer engine', () => {
    const home = temporaryHome();
    writeFileSync(join(home, 'state.json'), JSON.stringify({
      v: 2, min: 1, since: 'yesterday', onboarded: true, read: { a: 1, b: 'x' }, pins: ['a', 7], put: [],
      failed: { a: { at: 1, line: { say: 'state.stopped' } }, b: { at: 1 } }, quota: { codex: { at: 1, now: [] }, pi: 1 }, later: 1,
    }));
    const state = new State(home);
    expect(state.now).toEqual({
      since: 0, onboarded: true, read: { a: 1 }, put: {}, pins: ['a'], archived: [], removed: {}, hidden: [],
      failed: { a: { at: 1, line: { say: 'state.stopped' } } }, quota: { codex: { at: 1, now: [] } },
    });
    state.set({ pins: [] });
    state.end();
    expect(read(home)).toMatchObject({ v: 2, min: 1, later: 1, pins: [], read: { a: 1 } });
  });
});
