import { toDataURL } from 'qrcode';
import { authWindow, checkDigits } from '../../mobile/src/web-access/channel';
import { desktopKey, desktopLimit, desktopTicket } from '../../mobile/src/web-access/desktop-ticket';
import type { SocketFactory } from '../../mobile/src/web-access/guest';
import { Denied, secret } from './access';
import type { Agent, Host } from './model';
import { serveLink } from './web-host';

// This short-lived capability is separate from browser access. The only
// material that may leave is one ordinary single-use QR per selected scope.
export class PhonePairing {
  private active?: { id: string; ids: string[]; joined: boolean; close(): void };
  constructor(private changed: () => void) {}

  status() {
    if (this.active) return { id: this.active.id, joined: this.active.joined };
  }

  cancel(id: unknown) {
    if (id === this.active?.id) this.active?.close();
  }

  disconnected(id?: string) {
    if (!id || this.active?.ids.includes(id)) this.active?.close();
  }

  open(ids: unknown, agents: Agent[], host: Host, socket?: SocketFactory, follow?: (code: string, ids:string[]) => { key: string }) {
    if (!Array.isArray(ids) || !ids.length || ids.length > desktopLimit || new Set(ids).size !== ids.length)
      throw new Denied();
    const selected = ids.map(id => {
      const agent = agents.find(a => a.id === id && a.connected && !a.issue && !a.machine && !a.remoteGroup);
      if (!agent) throw new Denied();
      return agent;
    });
    if (follow && agents.some(a => a.connected && !a.issue && !a.machine && !a.remoteGroup && !ids.includes(a.id)))
      throw new Denied();
    this.active?.close();
    const id = secret();
    const manual = desktopTicket();
    const key = desktopKey(manual)!;
    const code = checkDigits(key);
    const expires = Date.now() + authWindow;
    let deadline = expires;
    const used = new Set<number>();
    let listed = false;
    let followed = false;
    let busy = false;
    return new Promise<{ id: string; manual: string; code: string; expires: number; image: string }>((resolve, reject) => {
      const current = () => this.active?.id === id && Date.now() < deadline;
      const link = serveLink(key, 'enroll', {
        listening: () => {
          void toDataURL(manual, { margin: 4, width: 416 }).then(image => {
            if (current()) resolve({ id, manual, code, expires, image });
            else link.close();
          }, () => link.close());
        },
        opened: () => {
          if (!current() || !this.active) throw new Denied();
          this.active.joined = true;
          this.changed();
          // The Worker also caps a joined device room at five minutes.
          clearTimeout(timer);
          deadline = Date.now() + 300_000;
          timer = setTimeout(() => link.close(), 300_000);
        },
        request: async (op, args) => {
          if (!current() || busy) throw new Denied();
          if (op === 'desktop.list' && !listed) {
            listed = true;
            return { code, ...(follow && { follow:true }), items: selected.map(a => ({ backend: a.backend, title: (a.project ?? '').slice(0, 96) })) };
          }
          if (op === 'desktop.follow' && listed && follow && !followed && used.size === selected.length) {
            followed = true;
            return follow(code, selected.map(a => a.id));
          }
          const index = args.index;
          if (op !== 'desktop.invite' || !listed || typeof index !== 'number' ||
              !Number.isInteger(index) || !selected[index] || used.has(index)) throw new Denied();
          used.add(index);
          busy = true;
          try {
            const { qr } = await host.invite(selected[index].id);
            if (!current()) throw new Denied();
            return { qr };
          } finally { busy = false; }
        },
        closed: () => {
          clearTimeout(timer);
          if (this.active?.id === id) {
            this.active = undefined;
            this.changed();
          }
          reject(Object.assign(Error(), { code: 'pairing_unavailable' }));
        },
      }, socket);
      let timer = setTimeout(() => link.close(), authWindow);
      this.active = { id, ids: selected.map(a => a.id), joined: false, close: link.close };
      this.changed();
    });
  }
}
