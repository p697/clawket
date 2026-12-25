import type { AgentAdapter, SessionUpdate } from '@clawket/agent-protocol';

export type ObservedUpdate = Readonly<{
  /** Rises with every new adapter and every lost socket. A lower one than seen before is outdated. */
  generation: number;
  mode: 'active' | 'watched';
  update: SessionUpdate;
}>;

export type ConnectionObserver = (event: ObservedUpdate) => void;

/**
 * Hands the updates of live adapters to the sources of the 4.0 client. It only
 * passes on what arrives anyway and asks an adapter for nothing. Without an
 * observer it does nothing at all.
 */
export class ConnectionObservers {
  private readonly listeners = new Map<string, Set<ConnectionObserver>>();
  private readonly generations = new WeakMap<AgentAdapter, number>();
  private last = 0;

  add(connectionId: string, listener: ConnectionObserver): () => void {
    const listeners = this.listeners.get(connectionId) ?? new Set();
    this.listeners.set(connectionId, listeners);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0 && this.listeners.get(connectionId) === listeners) this.listeners.delete(connectionId);
    };
  }

  deliver(connectionId: string, adapter: AgentAdapter, mode: ObservedUpdate['mode'], update: SessionUpdate): void {
    const listeners = this.listeners.get(connectionId);
    if (!listeners) return;
    const event = Object.freeze({ generation: this.generationOf(adapter), mode, update });
    for (const listener of [...listeners]) listener(event);
  }

  /** The same adapter keeps its generation when it moves between in use and watched. */
  generationOf(adapter: AgentAdapter): number {
    const known = this.generations.get(adapter);
    if (known !== undefined) return known;
    let ready = adapter.state === 'ready';
    adapter.on('state', (state) => {
      if (ready && state !== 'ready') this.generations.set(adapter, ++this.last);
      ready = state === 'ready';
    });
    this.generations.set(adapter, ++this.last);
    return this.last;
  }
}
