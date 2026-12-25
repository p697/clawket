import type { AgentAdapter, SessionUpdate } from '@clawket/agent-protocol';

export type ObservedUpdate = Readonly<{
  /** Rises with every new adapter and every lost socket. A lower one than seen before is outdated. */
  generation: number;
  mode: 'active' | 'watched';
  update: SessionUpdate;
}>;

export type ConnectionObserver = (event: ObservedUpdate) => void;

type AdapterLife = { generation: number; ready: boolean };

/**
 * Hands the updates of live adapters to the sources of the 4.0 client. It only
 * passes on what arrives anyway and asks an adapter for nothing. Without an
 * observer it does nothing at all.
 */
export class ConnectionObservers {
  private readonly listeners = new Map<string, Set<ConnectionObserver>>();
  private readonly lives = new WeakMap<AgentAdapter, AdapterLife>();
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
    let life = this.lives.get(adapter);
    if (!life) {
      const added = { generation: ++this.last, ready: false };
      life = added;
      this.lives.set(adapter, added);
      adapter.on('state', () => this.follow(adapter, added));
    }
    // Also on reading: the coordinator hears of a lost socket before the listener above does.
    this.follow(adapter, life);
    return life.generation;
  }

  private follow(adapter: AgentAdapter, life: AdapterLife): void {
    const ready = adapter.state === 'ready';
    if (life.ready && !ready) life.generation = ++this.last;
    life.ready = ready;
  }
}
