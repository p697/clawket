import { linkSource, type LinkRef } from '@clawket/inbox';
import { fromBase64Url, KeyPair, toBase64Url } from '@clawket/link/dh';
import { digest } from '@clawket/link/fingerprint';
import { relayHost } from '@clawket/link/invite';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';

const INDEX = 'clawket.link.devices.v1';
const ACCESS = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
const PENDING = 10 * 60_000;
const invalid = () => new Error('unavailable');
type RecordOfDevice = { pub: string; key: string; expires: number; link?: LinkRef };
type Records = Record<string, RecordOfDevice>;

function decoded(value: string, size = 32) {
  const bytes = typeof value === 'string' && value.length <= 43 && fromBase64Url(value);
  if (!bytes || bytes.length !== size) throw invalid();
  return bytes;
}
const idOf = (pub: string) => linkSource(digest(decoded(pub)));
const slot = (device: RecordOfDevice) => INDEX + '.' + device.key;

/** The index has only public information. A reinstall with an empty index cannot rediscover a Keychain key. */
function check(device: RecordOfDevice, id: string, link: LinkRef) {
  if (id !== link.id || link.pub !== device.pub || link.key !== device.key ||
      !relayHost(link.invited) || !relayHost(link.relay) || link.near.length > 4 ||
      typeof link.name !== 'string' || link.name.length > 256) throw invalid();
  decoded(link.room, 16);
}

/** Serialize read/modify/write, including expiry, across reloads and parallel joins from different 3.x connections. */
export class Vault {
  private tail = Promise.resolve();
  private expiry?: ReturnType<typeof setTimeout>;
  #quota = new Map<string, number[]>();
  #shared = new Map<string, string>();

  private queue<T>(task: (records: Records) => Promise<T>): Promise<T> {
    const answer = this.tail.then(async () => {
      const raw = await AsyncStorage.getItem(INDEX);
      const records: Records = raw == null ? {} : JSON.parse(raw);
      if (!records || typeof records !== 'object' || Array.isArray(records)) throw invalid();
      for (const [id, device] of Object.entries(records)) {
        if (idOf(device.pub) !== id || !Number.isFinite(device.expires)) throw invalid();
        decoded(device.key);
        if (device.link) check(device, id, device.link);
        else if (device.expires <= Date.now()) await this.forget(records, id);
      }
      try { return await task(records); }
      finally {
        clearTimeout(this.expiry);
        const until = Math.min(...Object.values(records).filter(d => !d.link).map(d => d.expires));
        if (Number.isFinite(until)) {
          this.expiry = setTimeout(() => { void this.links().catch(() => undefined); }, Math.max(1, until - Date.now()));
        }
      }
    });
    this.tail = answer.then(() => {}, () => {});
    return answer;
  }

  links() {
    return this.queue(async (records) => Object.values(records).flatMap(device => device.link ? [device.link] : []));
  }

  device(pub: string) {
    return this.queue(async (records) => {
      const id = idOf(pub);
      const existing = records[id];
      if (existing) {
        if (existing.pub !== pub) throw invalid();
        await this.readKey(existing);
        return { id, key: existing.key };
      }
      if (Object.keys(records).length >= 128) throw invalid();
      const pair = KeyPair.create();
      // Reject an unusable peer before it takes a device slot.
      pair.shared(decoded(pub));
      const key = toBase64Url(pair.pub);
      const device = { pub, key, expires: Date.now() + PENDING };
      await SecureStore.setItemAsync(slot(device), toBase64Url(pair.secret()), ACCESS);
      try { await AsyncStorage.setItem(INDEX, JSON.stringify({ ...records, [id]: device })); }
      catch {
        await SecureStore.deleteItemAsync(slot(device), ACCESS);
        throw invalid();
      }
      records[id] = device;
      return { id, key };
    });
  }

  private async readKey(device: RecordOfDevice) {
    const value = await SecureStore.getItemAsync(slot(device), ACCESS);
    if (!value) throw invalid();
    const pair = new KeyPair(decoded(value));
    if (toBase64Url(pair.pub) !== device.key) throw invalid();
    return pair;
  }

  dh(id: string, pub: string) {
    return this.queue(async (records) => {
      if (!Object.hasOwn(records, id)) throw invalid();
      const device = records[id]!;
      const now = Date.now();
      const times = (this.#quota.get(id) ?? []).filter(t => t > now - 60_000);
      if (times.length >= 30) throw invalid();
      this.#quota.set(id, [...times, now]);
      const cached = this.#shared.get(device.key);
      if (pub === device.pub && cached) return { secret: cached };
      const key = await this.readKey(device);
      const secret = toBase64Url(key.shared(decoded(pub)));
      if (pub === device.pub) this.#shared.set(device.key, secret);
      return { secret };
    });
  }

  save(link: LinkRef, official?: string) {
    return this.queue(async (records) => {
      const { id } = link;
      if (!Object.hasOwn(records, id)) throw invalid();
      const device = records[id]!;
      check(device, id, link);
      if (device.link && (device.link.invited !== link.invited || device.link.room !== link.room)) throw invalid();
      if (link.relay !== link.invited && link.relay !== official) throw invalid();
      const changed = { ...records, [id]: { ...device, link, expires: 0 } };
      await AsyncStorage.setItem(INDEX, JSON.stringify(changed));
      Object.assign(records, changed);
    });
  }

  private async forget(records: Records, id: string) {
    if (!Object.hasOwn(records, id)) return;
    const device = records[id]!;
    await SecureStore.deleteItemAsync(slot(device), ACCESS);
    this.#quota.delete(id);
    this.#shared.delete(device.key);
    delete records[id];
    if (Object.keys(records).length) await AsyncStorage.setItem(INDEX, JSON.stringify(records));
    else await AsyncStorage.removeItem(INDEX);
  }

  drop(id: string) { return this.queue((records) => this.forget(records, id)); }
  reset() {
    return this.queue(async (records) => {
      for (const id of Object.keys(records)) await this.forget(records, id);
    });
  }
}
export const phoneVault = new Vault();
