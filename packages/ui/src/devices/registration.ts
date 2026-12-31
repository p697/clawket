import type { Source, UiHost } from '@clawket/inbox';
import { say } from '../i18n/t';
import { whyOf } from '../store/outbox';
import type { SourceView } from '../store/sources';
import type { Store } from '../store/store';

type Job = { source: Source; version: string };

/** Only a live, authenticated computer of this phone may see its own registration. A change
 * during a slow request supersedes it, but two writes to one computer never run in parallel. */
export class Registrations {
  private current = new Map<string, Job>();
  private busy = new Set<string>();
  /** Computers that know the current address of this phone. */
  private known = new Set<string>();

  constructor(private host: UiHost, private store: Store, private report: (id: string, failed: boolean) => void) {}

  update(sources: readonly SourceView[], revision: number) {
    const { kind, can, links, access, language } = this.host;
    const next = new Map<string, Job>();
    if (kind === 'phone' && can.notify !== 'no' && !access.loading) {
      for (const { kind, id, phase, host, epoch, source } of sources) {
        if (kind !== 'link' || !host?.can.push || phase !== 'live' || !links.some(link => link.id === id)) continue;
        const version = JSON.stringify([epoch, revision, language, can.notify, can.notifyBody, access]);
        const old = this.current.get(id);
        next.set(id, old?.source === source && old.version === version ? old : { source, version });
      }
    }
    const before = this.current;
    this.current = next;
    for (const id of before.keys()) if (!next.has(id)) this.report(id, false);
    for (const [id, job] of next) if (job !== before.get(id) && !this.busy.has(id)) void this.send(id, job);
  }

  stop() { this.current.clear(); }

  /** The whole way of a notification, with the words of the first step that fails. Without `why` no computer is there. */
  async test(sources: readonly SourceView[], link?: string): Promise<{ ok: boolean; why?: string }> {
    let why: string | undefined;
    for (const { kind, id, phase, host } of sources) {
      if (kind !== 'link' || phase !== 'live' || (link !== undefined && link !== id)) continue;
      try {
        if (host?.can.push && !this.known.has(id) && !this.busy.has(id)) {
          const value = await this.host.ask({ t: 'push/reg', link: id });
          if (value) await this.store.ask(id, 'push', value);
        }
        await this.store.ask(id, 'push/test', {});
        return { ok: true };
      } catch (error) {
        why ??= say(whyOf(error));
      }
    }
    return { ok: false, ...(why && { why }) };
  }

  private async send(id: string, job: Job) {
    this.busy.add(id);
    this.known.delete(id);
    try {
      const value = await this.host.ask({ t: 'push/reg', link: id });
      if (this.current.get(id) !== job) return;
      if (!value) {
        this.report(id, this.host.can.notify === 'on');
        return;
      }
      await this.store.ask(id, 'push', value);
      this.known.add(id);
      if (this.current.get(id) === job) this.report(id, false);
    } catch {
      if (this.current.get(id) === job) this.report(id, true);
    } finally {
      this.busy.delete(id);
      const next = this.current.get(id);
      if (next && next !== job) void this.send(id, next);
    }
  }
}
