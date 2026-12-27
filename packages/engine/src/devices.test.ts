import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { KeyPair, toBase64Url } from '@clawket/link';
import { afterEach, describe as group, expect, it, vi } from 'vitest';
import { names, temporaryHome } from '../test/home';
import { Devices, describe, receiverOf, type DeviceRecord } from './devices';

const newKey = () => toBase64Url(KeyPair.create().pub);
const phone = (key = newKey(), more: Partial<DeviceRecord> = {}) => ({ key, name: 'Phone', kind: 'phone' as const, write: true, scope: 'all' as const, via: 'code' as const, ...more });
const read = (home: string) => JSON.parse(readFileSync(join(home, 'devices.json'), 'utf8')) as { devices: DeviceRecord[]; [field: string]: unknown };
/** No file can be written in the folder while this stands in the way. */
const block = (home: string) => mkdirSync(join(home, 'devices.json.tmp'));
const unblock = (home: string) => rmSync(join(home, 'devices.json.tmp'), { recursive: true });

afterEach(() => { vi.useRealTimers(); });

group('devices', () => {
  it('are on disk before anybody hears that they are in, and there at the next start', () => {
    const home = temporaryHome();
    const devices = new Devices(home);
    const added = devices.admit(phone(undefined, { scope: [{ agent: 'codex', roots: [home] }], write: false }));
    expect(read(home).devices).toEqual([added]);
    expect(added.id).toMatch(/^[0-9a-f]{8}$/);
    devices.end();
    const later = new Devices(home);
    expect(later.all).toEqual([added]);
    expect(later.byKey(added.key)).toEqual(added);
    expect(receiverOf(later.byId(added.id)!)).toEqual({ id: added.id, name: 'Phone', owner: false, write: false, scope: added.scope });
  });

  it('are not in when the disk refuses them', () => {
    const home = temporaryHome();
    const devices = new Devices(home);
    block(home);
    expect(() => devices.admit(phone())).toThrow();
    expect(devices.all).toEqual([]);
    expect(devices.troubles).toEqual([{ file: 'devices.json', what: 'unsaved' }]);
    unblock(home);
    devices.admit(phone());
    expect(devices.all).toHaveLength(1);
    expect(devices.troubles).toEqual([]);
  });

  it('keep id and name when they come again with a new code, and get exactly its rights', () => {
    const devices = new Devices(temporaryHome());
    const first = devices.admit(phone());
    devices.change(first.id, { name: 'Named by the owner' });
    const again = devices.admit(phone(first.key, { name: 'Other', write: false, scope: [{ agent: 'pi' }] }));
    expect(again).toMatchObject({ id: first.id, name: 'Named by the owner', write: false, scope: [{ agent: 'pi' }] });
    expect(devices.all).toHaveLength(1);
  });

  it('are out at once when they are removed, stay out over a restart, and only a new code lets them in', () => {
    const home = temporaryHome();
    const devices = new Devices(home);
    const old = devices.admit(phone(undefined, { from: ['pairing-1'], via: 'upgrade' }));
    const other = devices.admit(phone());
    devices.remove(old.id);
    expect(devices.all).toEqual([other]);
    devices.end();
    const later = new Devices(home);
    expect(later.byKey(old.key)).toBeUndefined();
    expect(later.wasRemoved({ key: old.key })).toBe(true);
    expect(later.wasRemoved({ key: newKey(), from: 'pairing-1' })).toBe(true);
    expect(later.wasRemoved({ key: newKey(), from: 'pairing-2' })).toBe(false);
    expect(later.wasRemoved({ key: other.key })).toBe(false);
    const back = later.admit(phone(old.key));
    expect(back.id).not.toBe(old.id);
    expect(later.wasRemoved({ key: old.key })).toBe(false);
    expect(later.wasRemoved({ from: 'pairing-1' })).toBe(false);
  });

  it('are out, and may do less, also while the disk refuses it, which is tried again', () => {
    vi.useFakeTimers();
    const home = temporaryHome();
    const devices = new Devices(home);
    const [one, two] = [devices.admit(phone()), devices.admit(phone())];
    block(home);
    expect(() => devices.remove(one.id)).toThrow('error.uncertain');
    expect(() => devices.change(two.id, { write: false })).toThrow('error.uncertain');
    expect(devices.byId(one.id)).toBeUndefined();
    expect(devices.byId(two.id)!.write).toBe(false);
    expect(devices.troubles).toHaveLength(1);
    vi.advanceTimersByTime(60_000);
    expect(read(home).devices).toHaveLength(2);
    unblock(home);
    vi.advanceTimersByTime(60_000);
    expect(read(home).devices).toEqual([{ ...two, write: false }]);
    expect(devices.troubles).toEqual([]);
  });

  it('write down when a device was here without a write for each time', () => {
    vi.useFakeTimers();
    const home = temporaryHome();
    const devices = new Devices(home);
    const { id } = devices.admit(phone());
    const before = readFileSync(join(home, 'devices.json'), 'utf8');
    for (let time = 0; time < 20; time += 1) devices.seen(id);
    expect(readFileSync(join(home, 'devices.json'), 'utf8')).toBe(before);
    devices.end();
    expect(read(home).devices[0]!.seen).toBe(Date.now());
    expect(vi.getTimerCount()).toBe(0);
  });

  it('come back from the copy as a whole when one entry cannot be read', () => {
    const good = phone();
    const wrong: Record<string, unknown>[] = [
      { scope: 'everything' }, { scope: [{ agent: 'codex', roots: 'all' }] }, { scope: undefined }, { write: 'yes' }, { key: 'short' }, { id: '' },
      { from: 'x' }, { name: 5 },
      { replacements: [{ agent: 'codex', fp: 'fp', project: 'relative' }] },
      { replacements: [{ agent: 'codex', fp: 'fp', write: 'yes' }] },
      { replacements: [{ agent: 'codex', fp: 'fp', moves: [{ key: 'old' }] }] },
      { replacements: [{ agent: 'codex', fp: 'fp', suspended: 'no' }] },
    ];
    for (const change of wrong) {
      const home = temporaryHome();
      const devices = new Devices(home);
      const kept = devices.admit(good);
      devices.end();
      const data = read(home);
      writeFileSync(join(home, 'devices.json'), JSON.stringify({ ...data, devices: [{ ...kept, ...change }] }));
      const later = new Devices(home);
      expect(later.all, JSON.stringify(change)).toEqual([kept]);
      expect(later.troubles.map(({ what }) => what)).toEqual(['broken']);
    }
    const home = temporaryHome();
    for (const name of ['devices.json', 'devices.json.bak']) writeFileSync(join(home, name), '{"v":1,"min":1,"devices":{}}');
    expect(new Devices(home).all).toEqual([]);
    expect(names(home).every((name) => name.includes('.broken-'))).toBe(true);
    console.log(`devices: ${wrong.length} wrong entries, none of them read as a right`);
  });

  it('remember the switches, and that the owner has not chosen yet', () => {
    const home = temporaryHome();
    const devices = new Devices(home);
    expect(devices.switches).toEqual({ lan: undefined, away: undefined });
    devices.turn({ away: false });
    devices.listensAt(4437);
    devices.end();
    const later = new Devices(home);
    expect(later.switches).toEqual({ lan: undefined, away: false });
    expect(later.port).toBe(4437);
  });
});

it('shows a device without its key, its push token and its pairings', () => {
  const push = { on: true as const, platform: 'ios' as const, token: 'secret-token', key: 'secret-key', kid: 'secret-kid', lang: 'en', need: true, done: false, body: true };
  const record: DeviceRecord = { ...phone('secret-pub'), id: 'a1', added: 5, push, from: ['secret-pairing'] };
  expect(describe(record)).toEqual({
    id: 'a1', name: 'Phone', kind: 'phone', at: 5, seen: 5, write: true, scope: 'all', push: { need: true, done: false, body: true },
  });
  expect(JSON.stringify(describe(record))).not.toContain('secret');
  expect(describe({ ...record, push: { on: false } })).not.toHaveProperty('push');
});
