import { setTimeout } from 'node:timers';
import { randomUUID } from 'node:crypto';
import { basename, extname } from 'node:path';
import { open, writeFile } from 'node:fs/promises';
import { closeSync, fstatSync, openSync, readSync, lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { linkSource, sourceOfEcho, splitKey, splitScoped, type AskHost, type Kept, type LinkRef, type Pic, type ToHost } from '@clawket/inbox';
import { digest, fromBase64Url, KeyPair, toBase64Url } from '@clawket/link';
import type { safeStorage } from 'electron';

type Storage = Pick<typeof safeStorage, 'isEncryptionAvailable' | 'getSelectedStorageBackend' | 'encryptString' | 'decryptString'>;
interface Entry { secret: string; link: LinkRef }
interface Handle { file: string; time: number; size: number; ino: number; dev: number; at: number }
const kinds: Record<string, string> = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp',
  '.pdf': 'application/pdf', '.txt': 'text/plain', '.md': 'text/markdown', '.csv': 'text/csv', '.json': 'application/json',
};
const max = 100 * 1024 * 1024;
interface Saved { v: 1; attachments?: Record<string, Handle>; links: Entry[]; last: Kept; prefs: Record<string, string> }
const blank = (): Saved => ({
  v: 1, links: [], prefs: {}, last: { v: 1, at: 0, lists: {}, drafts: {}, outbox: [], ui: {} },
});

function set<T>(values: Record<string, T>, key: string, value?: T): void {
  if (value === undefined) delete values[key];
  else Object.defineProperty(values, key, { value, writable: true, enumerable: true, configurable: true });
}

const decoded = (s: string): Uint8Array => {
  const value = fromBase64Url(s);
  if (value?.length !== 32) throw new Error('Invalid public key');
  return value;
};

/** A damaged vault is never overwritten. Without OS encryption all state stays in memory. */
export class Vault {
  private data = blank();
  private readonly downloads = new Map<string, Buffer[]>();
  private persist = false;
  private readonly pending = new Map<string, { pub: string; key: KeyPair; until: number }>();
  private readonly limits = new Map<string, { at: number[]; known?: string }>();
  private timer?: NodeJS.Timeout;

  constructor(private readonly file: string, private readonly storage?: Storage) {
    if (!storage?.isEncryptionAvailable() || (process.platform === 'linux' && storage.getSelectedStorageBackend() === 'basic_text')) return;
    try {
      const stat = lstatSync(file, { throwIfNoEntry: false });
      if (stat) {
        if (!stat.isFile() || stat.size > 32 * 1024 * 1024) return;
        const saved: Saved = JSON.parse(storage.decryptString(readFileSync(file)));
        if (saved.v !== 1 || saved.last?.v !== 1 || !saved.prefs || !Array.isArray(saved.links)) return;
        if (saved.links.some(({ secret, link }) => link.id !== linkSource(digest(decoded(link.pub))) ||
            link.key !== toBase64Url(new KeyPair(decoded(secret)).pub))) return;
        this.data = saved;
      }
      this.persist = true;
    } catch { /* Leave an unreadable vault alone. */ }
  }

  get links(): LinkRef[] { return this.data.links.map(row => row.link); }
  get last(): Kept | undefined { return this.data.last.at ? this.data.last : undefined; }
  get prefs(): Record<string, string> { return this.data.prefs; }

  /** Never send all saved lists and drafts in one boot envelope. Recover deferred drafts after paint. */
  boot() {
    const last = this.last;
    if (!last) return { last, deferred: [] as string[] };
    const first: Kept = { ...last, lists: {}, drafts: {} };
    const deferred: string[] = [];
    let room = 384 * 1024;
    const fits = (entry: unknown) => {
      const n = Buffer.byteLength(JSON.stringify(entry));
      if (n > room) return false;
      room -= n;
      return true;
    };
    for (const [key, draft] of Object.entries(last.drafts)) {
      if (key === last.ui.key || key === 'new' || fits({ [key]: draft })) set(first.drafts, key, draft);
      else deferred.push(key);
    }
    for (const [source, list] of Object.entries(last.lists)) {
      if (fits({ [source]: list })) set(first.lists, source, list);
    }
    return { last: first, deferred };
  }

  create(pub: string, now = Date.now()) {
    this.expire(now);
    const id = linkSource(digest(decoded(pub)));
    const found = this.data.links.find(row => row.link.id === id);
    if (found) return { id, key: found.link.key };
    if (this.pending.size >= 32 && !this.pending.has(id)) throw new Error('Too many pending connections');
    const key = this.pending.get(id)?.key ?? KeyPair.create();
    this.pending.set(id, { key, pub, until: now + 600_000 });
    return { id, key: toBase64Url(key.pub) };
  }

  private expire(now: number): void {
    for (const [id, row] of this.pending) if (row.until <= now) {
      this.pending.delete(id);
      this.limits.delete(id);
    }
  }

  dh(id: string, pub: string, now = Date.now()) {
    this.expire(now);
    const saved = this.data.links.find(row => row.link.id === id);
    const building = this.pending.get(id);
    const pair = saved ? new KeyPair(decoded(saved.secret)) : building?.key;
    if (!pair) throw new Error('Missing link');
    const known = pub === (saved?.link.pub ?? building?.pub);
    const limits = this.limits.get(id) ?? { at: [] };
    if (known && limits.known) return { secret: limits.known };
    limits.at = limits.at.filter(t => now - t < 60_000);
    if (limits.at.length >= 30) throw new Error('Too many requests');
    limits.at.push(now);
    this.limits.set(id, limits);
    const secret = toBase64Url(pair.shared(decoded(pub)));
    if (known) limits.known = secret;
    return { secret };
  }

  save(link: LinkRef): void {
    this.expire(Date.now());
    const old = this.data.links.find(row => row.link.id === link.id);
    const pending = this.pending.get(link.id);
    const secret = old?.secret ?? (pending && toBase64Url(pending.key.secret()));
    if (!secret || (old?.link.pub ?? pending?.pub) !== link.pub || link.key !== toBase64Url(new KeyPair(decoded(secret)).pub)) {
      throw new Error('Mismatched link');
    }
    this.commit({ ...this.data, links: [...this.data.links.filter(row => row.link.id !== link.id), { link, secret }] });
    this.pending.delete(link.id);
  }

  /** A pairing change is acknowledged only after atomic replacement of the encrypted file. */
  private commit(next: Saved) {
    if (!this.persist || !this.write(next)) throw new Error('Cannot save connections');
    this.data = next;
  }

  drop(id: string): void {
    if (!this.data.links.some(row => row.link.id === id)) return;
    const last = this.data.last;
    const belongs = (key?: string) => key !== undefined && splitKey(key)?.source === id;
    const lists = { ...last.lists };
    delete lists[id];
    const drafts = Object.fromEntries(Object.entries(last.drafts).filter(([key]) => !belongs(key)));
    const outbox = last.outbox.filter(echo => sourceOfEcho(echo) !== id);
    const prefs = { ...this.data.prefs };
    for (const name of Object.keys(prefs)) {
      if (name === 'new.place/' + id || name.startsWith('new.model/' + id + '/') ||
          (name === 'new.agent' && splitScoped(prefs[name])?.source === id)) delete prefs[name];
    }
    const attachments = { ...this.data.attachments };
    const retained = this.referenced([...Object.values(drafts), ...outbox]);
    for (const ref of this.referenced([...Object.values(last.drafts), ...last.outbox])) {
      if (!retained.has(ref)) delete attachments[ref];
    }
    this.commit({
      ...this.data, links: this.data.links.filter(row => row.link.id !== id), attachments, prefs,
      last: {
        ...last, lists, drafts, outbox,
        conv: belongs(last.conv?.key) ? undefined : last.conv,
        ui: belongs(last.ui.key) ? {} : last.ui,
      },
    });
    this.pending.delete(id);
    this.limits.delete(id);
  }

  private referenced(messages: { pics?: Pic[] }[]) {
    return new Set(messages.flatMap(d => d.pics?.map(p => p.id) ?? []));
  }

  keep(m: ToHost): void {
    const { last, prefs } = this.data;
    // A delayed keep must not resurrect data from a removed computer.
    const present = (id?: string) => id === 'here' || this.data.links.some(row => row.link.id === id);
    const known = (key: string) => present(splitKey(key)?.source);
    switch (m.t) {
      case 'keep/list':
        if (!present(m.source)) return;
        set(last.lists, m.source, m.list);
        break;
      case 'keep/draft':
        if (m.key !== 'new' && !known(m.key)) return;
        set(last.drafts, m.key, m.draft);
        break;
      case 'keep/outbox': last.outbox = m.outbox.filter(echo => present(sourceOfEcho(echo))); break;
      case 'keep/ui':
        if (m.ui.key && !known(m.ui.key)) return;
        last.ui = m.ui;
        break;
      case 'keep/conv':
        if (!known(m.key) || (m.conv && (m.conv.key !== m.key || m.conv.conv.key !== m.key))) return;
        if (m.conv || last.conv?.key === m.key) last.conv = m.conv;
        break;
      case 'keep/pref': set(prefs, m.name, m.value); break;
      default: return;
    }
    last.at = Date.now();
    this.timer ??= setTimeout(() => { this.flush(); }, 200);
  }

  async pick(files: string[]): Promise<Pic[]> {
    const attachments = this.data.attachments ??= {};
    const pics: Pic[] = [];
    for (const file of files) {
      if (!lstatSync(file).isFile()) throw new Error('Not a regular file');
      const handle = await open(file, 'r');
      try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size > max) throw new Error('Unsupported attachment');
        const id = randomUUID();
        attachments[id] = { file, time: stat.mtimeMs, size: stat.size, ino: stat.ino, dev: stat.dev, at: Date.now() };
        pics.push({ id, name: basename(file), mime: kinds[extname(file).toLowerCase()] ?? 'application/octet-stream', size: stat.size });
      } finally { await handle.close(); }
    }
    this.flush();
    return pics;
  }

  pic(id: string, at: number, n: number) {
    const saved = this.data.attachments?.[id];
    if (!saved || !Number.isSafeInteger(at) || !Number.isSafeInteger(n) || at < 0 || n <= 0 || at > saved.size ||
        !lstatSync(saved.file).isFile()) throw new Error('Invalid attachment');
    const fd = openSync(saved.file, 'r');
    try {
      const stat = fstatSync(fd);
      if (stat.size !== saved.size || stat.mtimeMs !== saved.time || stat.dev !== saved.dev || stat.ino !== saved.ino || !stat.isFile()) {
        throw new Error('Attachment changed');
      }
      const data = Buffer.alloc(Math.min(n, 256 * 1024, saved.size - at));
      const read = readSync(fd, data, 0, data.length, at);
      if (read !== data.length) throw new Error('Attachment changed');
      return { data: data.toString('base64'), more: at + read < saved.size };
    } finally { closeSync(fd); }
  }

  collect(part: Extract<AskHost, { t: 'file' }>) {
    const pieces = this.downloads.get(part.id) ?? [];
    this.downloads.delete(part.id);
    pieces.push(Buffer.from(part.data, 'base64'));
    if (pieces.length > 4096 || this.downloads.size >= 3 || pieces.reduce((n, p) => n + p.length, 0) > max) {
      throw new Error('File too large');
    }
    if (part.more) { this.downloads.set(part.id, pieces); return; }
    return {
      name: basename(part.name).replace(/[\\/:*?"<>|]/g, '_') || 'download',
      save: (path: string) => writeFile(path, Buffer.concat(pieces), { flag: 'wx', mode: 0o600 }),
    };
  }

  flush(): void {
    const kept = this.referenced([...Object.values(this.data.last.drafts), ...this.data.last.outbox]);
    const files = this.data.attachments ?? {};
    for (const [id, file] of Object.entries(files)) if (!kept.has(id) && file.at + 86_400_000 < Date.now()) delete files[id];
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.persist) this.write(this.data);
  }

  private write(data: Saved): boolean {
    if (!this.storage) return false;
    const temporary = this.file + '.' + randomUUID();
    try {
      const encrypted = this.storage.encryptString(JSON.stringify(data));
      if (encrypted.length > 32 * 1024 * 1024) return false;
      writeFileSync(temporary, encrypted, { mode: 0o600, flag: 'wx' });
      renameSync(temporary, this.file);
      return true;
    } catch {
      try { unlinkSync(temporary); } catch { /* Nothing was written. */ }
      return false;
    }
  }
}
