import { resolveCapabilities, type Capabilities, type ConnectionDescriptor, type SessionDescriptor } from '@clawket/agent-protocol';
import { agentFace, innerKey } from '@clawket/inbox';

import { isSavedCopy, readyConnectionOf } from '../chat/inbox-rows';
import type { ConnectionCoordinator, ConnectionRuntimeSnapshot, RosterConnectionGroup } from '../connection';
import { resolveCronRunSessionKey } from '../connection/adapters/cron-run-content';
import { sessionKeysMatch } from '../utils/session-key';
import type { InUse } from './conversation';
import { CutOff } from './cut-off';
import { hasAssistants } from './ids';
import type { Activity } from './live';
import { Ours } from './ours';

export type SourceCoordinator = Pick<
  ConnectionCoordinator,
  | 'fingerprintOf'
  | 'generationOf'
  | 'getAdapter'
  | 'getSnapshot'
  | 'markPromptSucceeded'
  | 'markSessionOpened'
  | 'observe'
  | 'readerOf'
  | 'refreshRoster'
  | 'standingOf'
>;

/** What the coordinator knows of one saved connection at this moment. It asks no computer for anything. */
export class SavedConnection {
  readonly id: string;
  /** What fell off the end of its list. */
  readonly cutOff = new CutOff();
  private readonly ours = new Ours();

  constructor(private readonly saved: ConnectionDescriptor, private readonly coordinator: SourceCoordinator) {
    this.id = saved.id;
  }

  /** As the registry has it now: name and Bridge change while the source runs. */
  get descriptor(): ConnectionDescriptor {
    return this.snapshot().connections.find(({ id }) => id === this.id) ?? this.saved;
  }

  /** What the Agent is called. An own model has no name but that of its connection. */
  get agentName(): string {
    const { name } = agentFace(this.saved.backendKind);
    return typeof name === 'string' ? name : this.descriptor.label;
  }

  /** With what fell off the end of its list and what this phone made, and without what it removed. */
  get group(): RosterConnectionGroup | undefined {
    const { told } = this;
    return told && this.ours.read(this.cutOff.read(told, this.listed, hasAssistants(this.saved.backendKind)));
  }

  /** A conversation made on this phone is there before the computer lists it. */
  made(session: SessionDescriptor, at: number): void {
    this.ours.add({ ...session, connectionId: this.id }, at);
  }

  /** One that was removed on this phone goes at once. */
  removed(session: string, at: number): void {
    this.cutOff.drop(session);
    this.ours.remove(session, at);
  }

  /** Its rows are what the computer has now, not a saved copy. */
  get listed(): boolean {
    const runtime = this.snapshot();
    const { told } = this;
    return told !== undefined && !isSavedCopy(told.source, {
      ready: readyConnectionOf(runtime) === this.id,
      watched: runtime.watchedConnections?.some(({ connectionId }) => connectionId === this.id) === true,
    });
  }

  /** Inner keys. */
  get archived(): Set<string> {
    return new Set(this.group?.agents.flatMap(({ sessions }) => sessions
      .filter(({ archived }) => archived)
      .map(({ key }) => innerKey(this.saved.backendKind, key))));
  }

  get capabilities(): Capabilities {
    return this.coordinator.readerOf(this.id)?.capabilities ?? resolveCapabilities(this.saved.backendKind);
  }

  get bridgeVersion(): string | undefined {
    return this.snapshot().connectionDetails[this.id]?.bridgeVersion ?? undefined;
  }

  get generation(): number | null {
    return this.coordinator.generationOf(this.id);
  }

  /** In use here, and ready. A watched connection reads no conversation. */
  get inUse(): InUse | null {
    const adapter = this.coordinator.getAdapter(this.id);
    const { generation } = this;
    return adapter?.state === 'ready' && generation !== null ? { adapter, generation } : null;
  }

  /** The runs, as events told them. */
  get running(): Activity[] {
    return (this.snapshot().runActivities ?? [])
      .filter(({ connectionId }) => connectionId === this.id)
      .map(({ runId, sessionKey }) => ({ runId, session: this.rowKey(sessionKey) }));
  }

  /** The conversation that shows what a backend tells under `key`. */
  rowKey(key: string): string {
    const mains = this.group?.agents.map(({ agent }) => agent.mainSessionKey) ?? [];
    return resolveCronRunSessionKey(key) ?? mains.find((main) => sessionKeysMatch(main, key)) ?? key;
  }

  /** As the coordinator has it. */
  private get told(): RosterConnectionGroup | undefined {
    return this.snapshot().roster.find(({ connection }) => connection.id === this.id);
  }

  private snapshot(): ConnectionRuntimeSnapshot {
    return this.coordinator.getSnapshot();
  }
}
