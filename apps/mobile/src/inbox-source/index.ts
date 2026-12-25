import type { ConnectionDescriptor } from '@clawket/agent-protocol';
import type { Access } from '@clawket/inbox';

import type { ConnectionCoordinator } from '../connection';
import type { Judge } from './outcomes';
import { PhoneSource, type Around, type SourceCoordinator } from './PhoneSource';

export { accessOf, type AccessInputs } from './access';
export { sourceIdOf } from './ids';
export type { PhoneSource } from './PhoneSource';

export type SourcesCoordinator = SourceCoordinator & Pick<ConnectionCoordinator, 'onUnpublishedChange' | 'subscribe'>;

export interface SourcesOptions {
  now?: () => number;
  judge?: Judge;
}

const UNKNOWN: Access = { loading: true, full: false, canAdd: false, rules: [] };

/**
 * One source for each saved connection, made and ended with the registry.
 */
export class PhoneSources {
  private readonly sources = new Map<string, PhoneSource>();
  private readonly listeners = new Set<() => void>();
  private readonly unsubscribe: Array<() => void>;
  private around: Around = { access: UNKNOWN, online: true };
  private list: readonly PhoneSource[] = [];

  constructor(private readonly coordinator: SourcesCoordinator, private readonly options: SourcesOptions = {}) {
    this.unsubscribe = [coordinator.subscribe(this.follow), coordinator.onUnpublishedChange(this.follow)];
    this.follow();
  }

  /** In the order of the registry. The same array until a connection comes or goes. */
  all = (): readonly PhoneSource[] => this.list;

  /** After a connection came or went. */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** What the shell alone knows: what this account may open, and whether the phone has a network. */
  surround(around: Partial<Around>): void {
    this.around = { ...this.around, ...around };
    this.each((source) => source.sync());
  }

  dispose(): void {
    for (const unsubscribe of this.unsubscribe) unsubscribe();
    this.each((source) => source.stop());
    this.sources.clear();
    this.list = [];
  }

  private readonly follow = (): void => {
    const { connections, initialized } = this.coordinator.getSnapshot();
    this.each((source) => source.sync());
    if (!initialized) return;
    const wanted = new Map(connections.map((connection) => [connection.id, connection]));
    const removed = [...this.sources].filter(([id]) => !wanted.has(id));
    const added = connections.filter(({ id }) => !this.sources.has(id));
    if (!removed.length && !added.length && connections.every(({ id }, index) => this.sources.get(id) === this.list[index])) return;
    for (const [id, source] of removed) {
      this.sources.delete(id);
      source.stop();
    }
    for (const connection of added) this.sources.set(connection.id, this.make(connection));
    this.list = connections.map(({ id }) => this.sources.get(id)!);
    for (const listener of [...this.listeners]) listener();
  };

  private make(connection: ConnectionDescriptor): PhoneSource {
    return new PhoneSource(connection, {
      coordinator: this.coordinator,
      around: () => this.around,
      now: this.options.now ?? Date.now,
      judge: this.options.judge,
    });
  }

  private each(work: (source: PhoneSource) => void): void {
    for (const source of this.sources.values()) work(source);
  }
}
