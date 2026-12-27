import type { Source, UiHost } from '@clawket/inbox';
import type { SourceView } from '../store/sources';
import type { Store } from '../store/store';

type Job = { source: Source; version: string };

/** Only a live, authenticated computer of this phone may see its own registration. A change
 * during a slow request supersedes it, but two writes to one computer never run in parallel. */
export class Registrations {
  private current = new Map<string, Job>();
  private busy = new Set<string>();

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

  private async send(id: string, job: Job) {
    this.busy.add(id);
    try {
      const value = await this.host.ask({ t: 'push/reg', link: id });
      if (this.current.get(id) !== job) return;
      if (!value) {
        this.report(id, this.host.can.notify === 'on');
        return;
      }
      await this.store.ask(id, 'push', value);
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
