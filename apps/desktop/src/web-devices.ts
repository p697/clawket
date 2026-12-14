import { hostname } from 'node:os';
import { toDataURL } from 'qrcode';
import {
  authWindow,
  checkDigits,
  newKey,
  parseTicket,
  phoneWindow,
  ticket,
  visitWindow,
  type Link,
  type Packet,
} from '../../mobile/src/web-access/channel';
import type { SocketFactory } from '../../mobile/src/web-access/guest';
import { Access, Denied, secret } from './access';
import { fromConnection, type WebPhone } from './model';
import { serveLink } from './web-host';

type Choice = { scope: string; title: string; backend: string };
type Scope = { computer?: true; threads: Choice[]; write: boolean };
type Phone = Scope & {
  id: string;
  key: string;
  expires: number;
  code: string;
  online: boolean;
  reconnect?: ReturnType<typeof setTimeout>;
  expiresTimer?: ReturnType<typeof setTimeout>;
  link?: Link;
  failures: number;
};
type Visit = {
  id: string;
  key: string;
  code: string;
  phone?: string;
  expires: number;
  write: boolean;
  link: Link;
};
type Hooks = {
  remember?(code: string, write: boolean, id: string): unknown;
  changed(): void;
  route(token: string, body: Packet): Promise<unknown>;
  socket?: SocketFactory;
};
export const allowed = new Set(['status', 'create', 'workspace', 'refresh', 'history', 'send', 'queue', 'receipt', 'exit']);
const problem = (code = 'web_unavailable') => Object.assign(Error(), { code });
const now = () => Date.now();
const onMachine = (scope: Scope, connection?: string) =>
  scope.threads.some((t) => fromConnection(t.scope, connection));

// This object lives only in the Electron main process. Only an owner action
// can prepare a phone delegation. No socket has the owner's local API key.
// A phone can choose a subset, but can never add a conversation or elevate
// its own ceiling. Every visit still has its own normal, revocable Access grant.
export class WebDevices {
  private visits = new Map<string, Visit>();
  private opening = new Map<string, { scope: Scope; phone?: string; cancel(): void }>();
  private phones = new Map<string, Phone>();
  private enrollment?: { id: string; scope: Scope; cancel(): void };
  constructor(
    private access: Access,
    private hooks: Hooks,
  ) {}

  list(): WebPhone[] {
    for (const phone of this.phones.values()) if (!this.live(phone)) this.forget(phone.id);
    return [...this.phones.values()].map((p) => ({
      id: p.id,
      code: p.code,
      expires: p.expires,
      count: p.threads.length,
      write: p.write,
      online: p.online,
    }));
  }
  code(id: string) {
    return this.visits.get(id)?.code;
  }

  disconnected(id?: string) {
    if (!id) {
      for (const v of this.visits.values()) this.access.revoke(v.id);
    }
    if (this.enrollment && onMachine(this.enrollment.scope, id)) this.enrollment.cancel();
    for (const item of this.opening.values()) if (onMachine(item.scope, id)) item.cancel();
    for (const p of this.phones.values()) if (onMachine(p, id)) this.forget(p.id);
    for (const visit of this.visits.values()) {
      const grant = this.access.list().find((g) => g.id === visit.id);
      if (!grant || [grant.thread, ...(grant.additional ?? [])].some((t) => t && fromConnection(t, id)))
        this.access.revoke(visit.id);
    }
  }
  revoked(id: string) {
    const visit = this.visits.get(id);
    if (visit) {
      this.visits.delete(id);
      visit.link.close();
      this.hooks.changed();
    }
  }

  async allow(raw: string, scope: Scope, phone?: Phone) {
    const visit = parseTicket(raw);
    if (!visit || visit.lane !== 'visit' || (scope.computer ? !!phone || !!scope.threads.length : !scope.threads.length) || scope.threads.length > 12)
      throw new Denied();
    const { key } = visit;
    if (
      this.visits.size + this.opening.size >= 8 ||
      this.opening.has(key) ||
      [...this.visits.values()].some((v) => v.key === key)
    )
      throw problem('web_busy');
    return new Promise<{ id: string }>((resolve, reject) => {
      const code = checkDigits(key);
      let remembered = false;
      let grant: ReturnType<Access['request']> | undefined;
      let timer: ReturnType<typeof setTimeout>;
      const start = now();
      const link = serveLink(
        key,
        'visit',
        {
          opened: () => {
            if (!this.opening.delete(key) || now() - start >= authWindow || (phone && !this.live(phone)))
              throw new Denied();
            grant = scope.computer ? this.access.computer(scope.write) : this.access.request();
            const [first, ...rest] = scope.threads;
            const end = now() + visitWindow;
            if (!scope.computer) this.access.allow(
              grant.id,
              first.scope,
              scope.write,
              now(),
              rest.map((t) => t.scope),
            );
            if (phone) this.access.get(grant.token).expires = Math.min(end, phone.expires);
            const expires = this.access.get(grant.token).expires;
            this.visits.set(grant.id, {
              id: grant.id,
              key,
              link,
              code,
              phone: phone?.id,
              write: scope.write,
              expires,
            });
            timer = setTimeout(() => link.close(), Math.max(0, expires - now()));
            this.hooks.changed();
            resolve({ id: grant.id });
          },
          request: async (op, args) => {
            if (op === 'remember' && grant && scope.computer && !remembered && this.hooks.remember) {
              this.access.get(grant.token);
              remembered = true;
              return this.hooks.remember(code, scope.write, grant.id);
            }
            if (!grant || !allowed.has(op) || (phone && !this.live(phone))) throw new Denied();
            const { token } = grant;
            const active = this.access.get(token);
            if (!active.thread && !active.computer) throw new Denied();
            const result = await this.hooks.route(token, { ...args, op });
            if (op !== 'exit' && (active !== this.access.get(token) || (phone && !this.live(phone))))
              throw new Denied();
            return result;
          },
          closed: () => {
            clearTimeout(timer);
            this.opening.delete(key);
            if (grant) this.access.revoke(grant.id);
            reject(problem('web_expired'));
          },
        },
        this.hooks.socket,
      );
      this.opening.set(key, { scope, phone: phone?.id, cancel: () => link.close() });
    });
  }

  cancel(id: string) {
    if (this.enrollment?.id === id) this.enrollment.cancel();
  }
  async enroll(scope: Scope) {
    if (this.phones.size >= 4) throw problem('web_busy');
    if (scope.computer || !scope.threads.length || scope.threads.length > 12) throw new Denied();
    this.enrollment?.cancel();
    const id = secret(),
      key = newKey(),
      code = checkDigits(key);
    const expires = now() + authWindow;
    const display = scope.threads.map(({ title, backend }) => ({ title, backend }));
    return new Promise<{ image: string; id: string; code: string; expires: number; manual: string }>(
      (resolve, reject) => {
        let used = false;
        const link = serveLink(
          key,
          'enroll',
          {
            listening: () => {
              void toDataURL(ticket('enroll', key), {
                margin: 4,
                width: 416,
                errorCorrectionLevel: 'M',
              }).then(
                (image) => {
                  if (this.enrollment?.id === id && now() < expires)
                    resolve({ image, id, code, expires, manual: ticket('enroll', key) });
                  else link.close();
                },
                () => link.close(),
              );
            },
            opened() {},
            request: async (op) => {
              if (used || this.enrollment?.id !== id || now() >= expires) throw new Denied();
              const machine = hostname()
                .replace(/\.local$/i, '')
                .slice(0, 96);
              if (op === 'review') return { machine, choices: display, write: scope.write };
              if (op !== 'accept') throw new Denied();
              used = true;
              const p: Phone = {
                ...scope,
                key: newKey(),
                id,
                code,
                expires: now() + phoneWindow,
                online: false,
                failures: 0,
              };
              this.phones.set(id, p);
              p.expiresTimer = setTimeout(() => this.forget(id), phoneWindow);
              this.listen(p);
              this.hooks.changed();
              return { key: p.key, machine, expires: p.expires };
            },
            closed: () => {
              clearTimeout(timer);
              if (this.enrollment?.id === id) this.enrollment = undefined;
              reject(problem());
            },
          },
          this.hooks.socket,
        );
        const timer = setTimeout(() => link.close(), authWindow);
        this.enrollment = { id, scope, cancel: () => link.close() };
      },
    );
  }
  forget(id: string) {
    const p = this.phones.get(id);
    if (!p) return;
    this.phones.delete(id);
    clearTimeout(p.reconnect);
    clearTimeout(p.expiresTimer);
    p.link?.close();
    for (const opening of this.opening.values()) if (opening.phone === id) opening.cancel();
    for (const visit of this.visits.values()) if (visit.phone === id) this.access.revoke(visit.id);
    this.hooks.changed();
  }
  private live(phone: Phone) {
    return this.phones.get(phone.id) === phone && now() < phone.expires;
  }

  private listen(p: Phone) {
    if (!this.live(p)) return;
    const retry = () => {
      if (!this.live(p)) return;
      p.online = false;
      p.link = undefined;
      // Only the passive listening socket reconnects. Grants and commands
      // are never replayed when a phone, browser or host goes offline.
      const delay = Math.min(60_000, 600 * 2 ** Math.min(p.failures++, 7));
      p.reconnect = setTimeout(() => this.listen(p), delay);
      this.hooks.changed();
    };
    try {
      p.link = serveLink(
        p.key,
        'phone',
        {
          listening: () => {
            p.online = true;
            this.hooks.changed();
          },
          opened: () => {
            if (!this.live(p)) throw new Denied();
            p.failures = 0;
          },
          request: async (op, body) => {
            if (!this.live(p)) throw new Denied();
            if (op === 'review') {
              const visits = [...this.visits.values()]
                .filter((v) => v.phone === p.id)
                .map(({ id, code, expires, write }) => ({ id, code, expires, write }));
              return {
                visits,
                write: p.write,
                choices: p.threads.map(({ title, backend }) => ({ title, backend })),
              };
            }
            if (op === 'revoke') {
              const id = body.id;
              if (typeof id !== 'string' || this.visits.get(id)?.phone !== p.id) throw new Denied();
              this.access.revoke(id);
              return {};
            }
            if (op === 'forget') return {};
            if (
              op !== 'allow' ||
              typeof body.ticket !== 'string' ||
              typeof body.write !== 'boolean' ||
              (body.write && !p.write) ||
              !Array.isArray(body.picks) ||
              !body.picks.length ||
              body.picks.length > p.threads.length ||
              new Set(body.picks).size !== body.picks.length ||
              body.picks.some((idx) => !Number.isInteger(idx) || idx < 0 || idx >= p.threads.length)
            )
              throw new Denied();
            const threads = body.picks.map((idx) => p.threads[idx]);
            return this.allow(body.ticket, { threads, write: body.write }, p);
          },
          // Queue the final reply before closing the control socket. Removal
          // still revokes every grant even if the visitor loses the reply.
          sent: (op) => {
            if (op === 'forget') this.forget(p.id);
          },
          closed: retry,
        },
        this.hooks.socket,
      );
    } catch {
      retry();
    }
  }
}
