import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { temporaryHome } from '../test/home';
import { archiveEngine, attach, engineMode, setEngineMode, stopManagedEngine } from './client';
import { startLocalEngine } from './local';

const start = (home: string, by: 'service' | 'desktop' = 'service', after?: string) => startLocalEngine({
  home, by, after, version: '1.2.3', agents: [], user: home, env: {},
  relay: { origin: 'http://127.0.0.1:1', as: { origin: 'https://relay.invalid' } },
  addresses: async () => [], proxy: async () => undefined,
});

it('does not enable the service by reading settings, and keeps unknown fields on explicit changes', () => {
  const home = temporaryHome();
  const path = join(home, 'config.json');
  expect(engineMode(home)).toBe('stopped');
  expect(existsSync(path)).toBe(false);
  writeFileSync(path, JSON.stringify({ v: 2, min: 1, enabled: true, future: 'keep' }));
  expect(engineMode(home)).toBe('on');
  setEngineMode('off', home);
  expect(engineMode(home)).toBe('off');
  setEngineMode('on', home);
  expect(engineMode(home)).toBe('on');
  expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ v: 2, min: 1, enabled: true, future: 'keep' });
  setEngineMode('stopped', home);
  expect(engineMode(home)).toBe('stopped');
});

it('refuses to stop a desktop owner or archive its live state', async () => {
  const home = temporaryHome();
  const engine = await start(home, 'desktop');
  try {
    await expect(stopManagedEngine(home)).rejects.toThrow(/desktop/);
    setEngineMode('off', home);
    await expect(archiveEngine(home)).rejects.toThrow(/running/);
    expect((await attach(home))?.info.by).toBe('desktop');
  } finally { await engine?.stop(); }
});

it('restarts only the confirmed service run, and archives just engine data after shutdown', async () => {
  const home = temporaryHome();
  let engine = await start(home);
  try {
    const { turns, after } = await stopManagedEngine(home, true);
    expect(turns).toBe(0);
    expect(after).toBe(engine?.info.nonce);
    await engine?.ended;
    engine = await start(home, 'service', after);
    expect(engine?.info.nonce).toBeTruthy();
    expect(engine?.info.nonce).not.toBe(after);
    await stopManagedEngine(home);
    expect(await attach(home)).toBeUndefined();
    writeFileSync(join(home, 'test-marker'), 'untouched');
    await expect(archiveEngine(home)).rejects.toThrow(/off/);
    setEngineMode('off', home);
    const backup = await archiveEngine(home);
    expect(existsSync(join(backup, 'owner.token'))).toBe(true);
    expect(existsSync(join(home, 'owner.token'))).toBe(false);
    expect(readFileSync(join(home, 'test-marker'), 'utf8')).toBe('untouched');
    expect(engineMode(home)).toBe('off');
  } finally { await engine?.stop(); }
}, 25_000);
