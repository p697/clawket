import type { ConnectionDescriptor } from '@clawket/agent-protocol';
import type { Access } from '@clawket/inbox';

import { SourceBroker, type BrokerCoordinator } from './broker';
import type { SourceCoordinator } from './connection';
import type { Judge } from './outcomes';
import { PhoneSource, type Around } from './PhoneSource';
import type { SendTools } from './post';
import type { SendReport } from './report';

export { accessOf, type AccessInputs } from './access';
export { sourceIdOf } from './ids';
export type { PhoneSource } from './PhoneSource';
export type { SendTools } from './post';
export type { SendReport } from './report';

export type SourcesCoordinator = SourceCoordinator & BrokerCoordinator;

export interface SourcesOptions {
  now?: () => number;
  judge?: Judge;
  /** Makes attachments ready to be sent. */
  send?: SendTools;
  report?: SendReport;
}

const UNKNOWN: Access = { loading: true, full: false, canAdd: false, rules: [] };

/**
 * One source for each saved connection, made and ended with the registry.
 */
export class PhoneSources {
  /** Decides which connection is in use. Whoever writes, or opens a native page, does so through it. */
  readonly broker: SourceBroker;
  private readonly sources = new Map<string, PhoneSource>();
  private readonly listeners = new Set<() => void>();
  private readonly unsubscribe: Array<() => void>;
  private around: Around = { access: UNKNOWN, online: true };
  private list: readonly PhoneSource[] = [];
  /** The connection of the conversation on screen. */
  private viewed: string | null = null;

  constructor(private readonly coordinator: SourcesCoordinator, private readonly options: SourcesOptions = {}) {
    this.broker = new SourceBroker(coordinator);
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
    this.broker.dispose();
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
      look: (on, by) => this.look(connection.id, on, by),
      now: this.options.now ?? Date.now,
      judge: this.options.judge,
      writing: { broker: this.broker, coordinator: this.coordinator, send: this.options.send, report: this.options.report },
    });
  }

  /** The conversation left may say so after the next one was opened. */
  private look(connectionId: string, on: boolean, by: 'user' | 'page'): void {
    if (!on && this.viewed !== connectionId) return;
    this.viewed = on ? connectionId : null;
    this.broker.view(this.viewed, by);
  }

  private each(work: (source: PhoneSource) => void): void {
    for (const source of this.sources.values()) work(source);
  }
}
