import { KeyPair, toBase64Url } from '@clawket/link/dh';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { Vault } from './vault';

const before = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
const secrets = new Map<string, string>();
const index = new Map<string, string>();
const peer = toBase64Url(new KeyPair(new Uint8Array(32).fill(7)).pub);
const other = toBase64Url(new KeyPair(new Uint8Array(32).fill(17)).pub);
const origin = 'https://example.invalid';
const address = { room: toBase64Url(new Uint8Array(16)), name: 'Studio', invited: origin, relay: origin, near: [] };
beforeAll(() => Object.defineProperty(globalThis, 'crypto', { configurable: true, value: require('node:crypto').webcrypto }));
afterAll(() => {
  if (before) Object.defineProperty(globalThis, 'crypto', before);
  else Reflect.deleteProperty(globalThis, 'crypto');
});
beforeEach(() => {
  jest.useFakeTimers();
  secrets.clear();
  index.clear();
  jest.mocked(AsyncStorage.getItem).mockImplementation(async name => index.get(name) ?? null);
  jest.mocked(AsyncStorage.setItem).mockImplementation(async (name, v) => { index.set(name, v); });
  jest.mocked(AsyncStorage.removeItem).mockImplementation(async name => { index.delete(name); });
  jest.mocked(SecureStore.getItemAsync).mockImplementation(async name => secrets.get(name) ?? null);
  jest.mocked(SecureStore.setItemAsync).mockImplementation(async (name, v) => { secrets.set(name, v); });
  jest.mocked(SecureStore.deleteItemAsync).mockImplementation(async name => { secrets.delete(name); });
});
afterEach(() => { jest.clearAllTimers(); jest.useRealTimers(); });

it('reuses one device across simultaneous upgrades, restarts and repeated scans', async () => {
  const vault = new Vault();
  const [a, b] = await Promise.all([vault.device(peer), vault.device(peer)]);
  expect(a).toEqual(b);
  expect(secrets.size).toBe(1);
  expect(await vault.links()).toEqual([]);
  const link = { ...address, ...a, pub: peer };
  await vault.save(link);
  jest.advanceTimersByTime(700_000);
  const next = new Vault();
  expect(await next.links()).toEqual([link]);
  expect(await next.device(peer)).toEqual(a);
  const list = JSON.stringify([...index.values()]);
  expect([...secrets.values()].some(value => list.includes(value))).toBe(false);
  await next.drop(a.id);
  expect(secrets.size).toBe(0);
  await expect(next.dh(a.id, peer)).rejects.toThrow();
});

it('expires only unused keys even when the app slept past the deadline', async () => {
  const vault = new Vault();
  const a = await vault.device(peer);
  const b = await vault.device(other);
  await vault.save({ ...address, ...b, pub: other });
  jest.setSystemTime(Date.now() + 600_001);
  await expect(vault.dh(a.id, peer)).rejects.toThrow();
  expect((await vault.links()).map(x => x.id)).toEqual([b.id]);
  expect(secrets.size).toBe(1);
  await vault.reset();
  expect(secrets.size).toBe(0);
});

it('does not replace a missing or temporarily inaccessible key with a new identity', async () => {
  const vault = new Vault();
  const first = await vault.device(peer);
  jest.mocked(SecureStore.getItemAsync).mockRejectedValueOnce(new Error('locked'));
  await expect(vault.device(peer)).rejects.toThrow();
  expect(await vault.device(peer)).toEqual(first);
  secrets.clear();
  await expect(vault.device(peer)).rejects.toThrow();
  expect(secrets.size).toBe(0);
});

it('does not leave a key behind when the index cannot be committed', async () => {
  const vault = new Vault();
  jest.mocked(AsyncStorage.setItem).mockRejectedValueOnce(new Error('full'));
  await expect(vault.device(peer)).rejects.toThrow();
  expect(secrets.size).toBe(0);
});

it('binds both keys and keeps the original relay when the computer changes address', async () => {
  const vault = new Vault();
  const device = await vault.device(peer);
  const link = { ...address, ...device, pub: peer };
  for (const bad of [{ id: 'here' }, { pub: other }, { key: other }, { room: 'short' }, { relay: 'https://other.invalid' }]) {
    await expect(vault.save({ ...link, ...bad })).rejects.toThrow();
  }
  await vault.save(link);
  const updated = { ...link, relay: 'https://alternate.invalid' };
  await vault.save(updated, updated.relay);
  await expect(vault.save({ ...updated, invited: updated.relay })).rejects.toThrow();
  expect(await vault.links()).toEqual([updated]);
});

it('limits requests per computer and caches only the known computer result', async () => {
  const vault = new Vault();
  const { id } = await vault.device(peer);
  const b = await vault.device(other);
  const reads = jest.mocked(SecureStore.getItemAsync);
  reads.mockClear();
  await vault.dh(id, peer);
  await vault.dh(id, peer);
  expect(reads).toHaveBeenCalledTimes(1);
  await vault.dh(id, other);
  await vault.dh(id, other);
  expect(reads).toHaveBeenCalledTimes(3);
  for (let i = 4; i < 30; i++) await vault.dh(id, peer);
  await expect(vault.dh(id, peer)).rejects.toThrow();
  await vault.dh(b.id, other);
  jest.advanceTimersByTime(60_001);
  await vault.dh(id, peer);
});
