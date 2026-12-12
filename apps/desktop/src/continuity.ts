import type { Agent, Workspace } from './model';

// For display only. The host never consumes these rows for authorization.
// A disconnected local contact keeps its place and draft. Guests, remote
// peers and successful empty catalogs must not inherit old sessions.
export function retainLocalRows(last: Workspace | undefined, fresh: Workspace): Workspace {
  if (!last?.local || !fresh.local) return fresh;
  const prior = last.agents.filter((a) => !a.machine && (a.connected || a.reconnecting));
  const keep = (a: Agent): Agent => {
    if (a.machine || (a.connected && a.issue !== 'main_unavailable')) return a;
    const prev = prior.find((old) => old.id === a.id && old.backend === a.backend);
    if (!prev || (a.issue === 'main_unavailable' && !prev.sessions.some((t) => t.direct === 'main')))
      return a;
    return {
      ...prev,
      ...a,
      connected: false,
      reconnecting: true,
      sessions: prev.sessions,
      create: false,
      images: false,
      projects: [],
      issue: a.issue,
    };
  };
  const agents = fresh.agents.map(keep);
  for (const a of prior) {
    if (!agents.some((next) => next.id === a.id))
      agents.push(keep({ ...a, connected: false, installed: false, issue: 'disconnected' }));
  }
  return { ...fresh, agents };
}

// A stream can emit faster than a history read completes. Keep the current
// read, replace its single trailing request, and discard work on unmount.
export class SingleReader {
  private next?: () => Promise<void>;
  private busy = false;
  private disposed = false;
  get closed() {
    return this.disposed;
  }
  request(read: () => Promise<void>) {
    if (this.disposed) return;
    this.next = read;
    if (!this.busy) void this.drain();
  }
  private async drain() {
    this.busy = true;
    try {
      while (this.next && !this.disposed) {
        const read = this.next;
        this.next = undefined;
        await read();
      }
    } finally {
      this.busy = false;
    }
  }
  close() {
    this.disposed = true;
    this.next = undefined;
  }
}
