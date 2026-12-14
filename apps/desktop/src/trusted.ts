import { createHmac } from 'node:crypto';
import { lstatSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { safeStorage } from 'electron';
import { isKey, newKey, visitWindow, type Link } from '../../mobile/src/web-access/channel';
import type { SocketFactory } from '../../mobile/src/web-access/guest';
import { desktopLimit } from '../../mobile/src/web-access/desktop-ticket';
import { Access, Denied, secret } from './access';
import type { Agent, Host } from './model';
import { allowed } from './web-devices';
import { serveLink } from './web-host';

type Device = {
  id: string; key: string; code: string; kind: 'phone' | 'computer'; write: boolean; seen: string[];
};
type Active = Device & {
  initial?: string; grant?: string; link?: Link; retry?: ReturnType<typeof setTimeout>; failures: number;
};
export type Vault = { read(): Device[]; save(rows: Device[]): void };

export function deviceVault(path: string, storage: typeof safeStorage): Vault | undefined {
  if (!storage.isEncryptionAvailable() ||
    (process.platform === 'linux' && storage.getSelectedStorageBackend() === 'basic_text')) return;
  return {
    read() {
      const file = lstatSync(path, { throwIfNoEntry: false });
      if (!file) return [];
      if (!file.isFile() || file.size > 512 * 1024) throw new Denied();
      return JSON.parse(storage.decryptString(readFileSync(path)));
    },
    save(rows) {
      const tmp = path + '.' + secret();
      writeFileSync(tmp, storage.encryptString(JSON.stringify(rows)), { flag: 'wx', mode: 0o600 });
      renameSync(tmp, path);
    },
  };
}
const local = (a: Agent) => a.connected && !a.issue && !a.remoteGroup && !a.machine;
const tag = (key: string, id: string) => createHmac('sha256', key).update(id).digest('hex');
// Browser keeps a non-exportable HMAC key, never the socket credential.
function browserKey(seed: string) {
  const bytes = createHmac('sha256', seed).update('clawket.browser.v1').digest();
  return Array.from(bytes, b => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b & 31]).join('');
}

export class Trusted {
  private devices = new Map<string, Active>();
  constructor(private vault: Vault | undefined, private access: Access, private host: Host, private hooks: {
    changed(): void; agents(): Promise<Agent[]>; route(token: string, body: Record<string, unknown>): Promise<unknown>;
    socket?: SocketFactory;
  }) {
    try {
      const rows = vault?.read() ?? [];
      if (!Array.isArray(rows) || rows.length > 8 || rows.some(d =>
        !d || !isKey(d.key) || typeof d.id !== 'string' || !/^\d{6}$/.test(d.code) ||
        !['computer','phone'].includes(d.kind) || typeof d.write !== 'boolean' ||
        !Array.isArray(d.seen) || d.seen.length > 256 || d.seen.some(x => !/^[a-f0-9]{64}$/.test(x)))) throw new Denied();
      for (const row of rows) this.start(row);
    } catch { this.vault = undefined; }
  }

  get available() { return !!this.vault && this.devices.size < 8; }
  list() {
    return [...this.devices.values()].map(({ id, code, kind, write }) => ({ id, code, kind, write }));
  }
  private save(next?: Device, omit?: string) {
    if (!this.vault) throw new Denied();
    const rows = [...this.devices.values()].filter(d => d.id !== omit)
      .map(({ id, key, code, kind, write, seen }) => ({ id, key, code, kind, write, seen }));
    if (next) rows.push(next);
    this.vault.save(rows);
  }
  add(code: string, write: boolean, initial?: string, ids: string[] = []) {
    if (!this.available) throw new Denied();
    const seed = newKey();
    const key = initial ? browserKey(seed) : seed;
    const row: Device = { id: secret(), code, key, write, kind: initial ? 'computer' : 'phone', seen: ids.map(id => tag(key,id)) };
    this.save(row);
    this.start(row, initial);
    this.hooks.changed();
    return { key: seed };
  }
  private start(row: Device, initial?: string) {
    const device = { ...row, initial, failures: 0 };
    this.devices.set(row.id, device);
    this.listen(device);
  }
  remove(id: string) {
    if (!this.devices.has(id)) return;
    this.save(undefined, id);
    this.stop(id);
    this.hooks.changed();
  }
  revoke(grant: string) {
    for (const d of this.devices.values()) if (d.grant === grant || d.initial === grant) this.remove(d.id);
  }
  expired(id: string) {
    for (const d of this.devices.values()) if (d.grant === id) d.link?.close();
  }
  private stop(id: string) {
    const d = this.devices.get(id)!;
    this.devices.delete(id);
    clearTimeout(d.retry);
    d.link?.close();
    if (d.initial) this.access.revoke(d.initial);
    if (d.grant) this.access.revoke(d.grant);
  }
  close() { for (const id of this.devices.keys()) this.stop(id); }

  private listen(d: Active) {
    const live = () => this.devices.get(d.id) === d;
    if (!live()) return;
    let grant: ReturnType<Access['request']> | undefined;
    let timeout: ReturnType<typeof setTimeout>;
    let busy = false;
    let choices: Agent[] | undefined;
    const issued = new Set<number>();
    const retry = () => {
      clearTimeout(timeout);
      d.link = undefined;
      d.grant = undefined;
      if (grant) this.access.revoke(grant.id);
      if (live()) d.retry = setTimeout(() => this.listen(d), Math.min(60000, 700 * 2 ** Math.min(7, d.failures++)));
    };
    try {
      const link = serveLink(d.key, d.kind, {
        opened: () => {
          if (!live()) throw new Denied();
          if (d.kind === 'computer') {
            grant = this.access.computer(d.write);
            d.grant = grant.id;
            timeout = setTimeout(() => link.close(), visitWindow);
            this.hooks.changed();
          }
          d.failures = 0;
        },
        request: async (op, args) => {
          const current = () => live() && d.link === link;
          if (!current()) throw new Denied();
          if (grant) {
            if (!allowed.has(op)) throw new Denied();
            this.access.get(grant.token);
            const result = await this.hooks.route(grant.token, { ...args, op });
            if (!current()) throw new Denied();
            this.access.get(grant.token);
            return result;
          }
          if (d.kind !== 'phone' || busy) throw new Denied();
          busy = true;
          try {
            if (op === 'desktop.list' && !choices) {
              choices = (await this.hooks.agents()).filter(a => local(a) && !d.seen.includes(tag(d.key,a.id)))
                .slice(0, Math.min(desktopLimit, 256 - d.seen.length));
              if (!current()) throw new Denied();
              return { items: choices.map(({backend}) => ({backend, title:''})) };
            }
            const i = args.index;
            if (typeof i !== 'number' || !Number.isInteger(i) || !choices?.[i]) throw new Denied();
            const agent = choices[i];
            if (op === 'desktop.saved' && issued.delete(i)) {
              d.seen.push(tag(d.key,agent.id));
              try { this.save(); } catch (error) { d.seen.pop(); throw error; }
              return {};
            }
            if (op !== 'desktop.invite' || issued.has(i) || d.seen.includes(tag(d.key,agent.id))) throw new Denied();
            const { qr } = await this.host.invite(agent.id);
            if (!current()) throw new Denied();
            issued.add(i);
            return { qr };
          } finally { busy = false; }
        },
        closed: retry,
      }, this.hooks.socket);
      d.link = link;
    } catch { retry(); }
  }
}
