import type { Capabilities, ConnectionDescriptor, SessionUpdate } from '@clawket/agent-protocol';
import { failureOf, formatPreviewLine, isSilentReplyText, type Access, type Item, type ItemAction, type Say, type Text } from '@clawket/inbox';

import { getMessageQueueStore, messageQueueScopeKey } from '../chat/messageQueue';
import type { RosterConnectionGroup } from '../connection';
import { ChatCacheService } from '../services/chat-cache';
import { InboxMarks, type PutMarks } from '../services/inbox-marks';
import { SessionPreferencesService, type AgentRosterPreferences } from '../services/session-preferences';
import type { Asks } from './asks';
import { ItemTable, type Verdict } from './items';
import type { LiveRuns } from './live';
import { Outcomes, type Judge } from './outcomes';

export interface ListingDeps {
  source: string;
  connection: ConnectionDescriptor;
  agentName: () => string;
  now: () => number;
  judge?: Judge;
  group: () => RosterConnectionGroup | undefined;
  capabilities: () => Capabilities;
  access: () => Access;
  may: () => readonly ItemAction[];
  asks: Asks;
  live: LiveRuns;
  changed: () => void;
}

/** The rows of one connection, with all that this phone adds to what the connection says. */
export class Listing {
  readonly table = new ItemTable();
  /** From this phone's storage. Nothing is shown before it is read. */
  since?: number;
  private put: PutMarks = {};
  private readonly outcomes: Outcomes;
  private readonly pins = new Map<string, AgentRosterPreferences>();
  /** Two pins at once must not lose each other. */
  private pinning: Promise<unknown> = Promise.resolve();
  /** What a backend said went wrong in a run that has not ended, by session. */
  private readonly troubles = new Map<string, { runId?: string; text: string }>();

  constructor(private readonly deps: ListingDeps) {
    this.outcomes = new Outcomes(deps.judge);
  }

  async load(): Promise<void> {
    const { id } = this.deps.connection;
    const [since, put] = await Promise.all([InboxMarks.since(this.deps.now()), InboxMarks.read(id)]);
    this.since = since;
    this.put = put;
  }

  /** All saved conversations are read for it, so nothing waits for it. */
  async remember(): Promise<void> {
    this.outcomes.remember(await ChatCacheService.latestReplies(this.deps.connection.id).catch(() => []));
    this.deps.changed();
  }

  /** `current`: as the computer has them. Otherwise saved ones, which only name conversations. */
  read(current: boolean): Map<string, Item> {
    const { access, asks, capabilities: readCapabilities, connection, group, live, may, source } = this.deps;
    const capabilities = readCapabilities();
    const { ended, failed, saidAt, verdicts } = this.outcomes;
    const since = this.since ?? 0;
    const queues = getMessageQueueStore();
    return this.table.read({
      source,
      agent: connection.backendKind,
      group: group(),
      current,
      support: {
        questions: capabilities.agentQuestions === true,
        approvals: capabilities.execApproval,
        branches: capabilities.sessionBranch === true,
      },
      may: may(),
      pins: this.pins,
      put: this.put,
      since,
      access: access(),
      asks: asks.byRow(),
      runs: new Map([...live.sessions()].map((session): [string, Text | undefined] => [session, live.doing(session)])),
      ended,
      failed,
      verdicts,
      saidAt,
      queued: (session) => queues.read(messageQueueScopeKey(connection.id, session)).items.length,
    });
  }

  /** Pins of an assistant are read when it first appears. */
  async loadPins({ agents }: RosterConnectionGroup): Promise<void> {
    const missing = agents.map(({ agent }) => agent.agentId).filter((agentId) => !this.pins.has(agentId));
    if (!missing.length) return;
    for (const agentId of missing) this.pins.set(agentId, { agentPinned: false, pinnedSessionKeys: [] });
    await Promise.all(missing.map(async (agentId) => {
      this.pins.set(agentId, await SessionPreferencesService.getAgentPreferences(this.deps.connection.id, agentId));
    }));
    this.deps.changed();
  }

  /** `main`: the standing conversation of the assistant, which is pinned as the assistant. */
  pin({ agentId, key, main }: { agentId: string; key: string; main: boolean }, on: boolean): Promise<void> {
    const { id } = this.deps.connection;
    return this.prefer(agentId, () => (main
      ? SessionPreferencesService.setAgentPinned(id, agentId, on, key)
      : SessionPreferencesService.setPinnedSession(id, agentId, key, on)));
  }

  /** The user put the row away as it was at `at`, or took that back. */
  async mark(session: string, at: number | undefined): Promise<void> {
    this.put = await InboxMarks.put(this.deps.connection.id, session, at);
    this.deps.changed();
  }

  /** Nothing of a removed conversation stays, and nothing of any other goes. */
  async forget({ agentId, key, session }: { agentId: string; key: string; session: string }): Promise<void> {
    if (Object.hasOwn(this.put, session)) await this.mark(session, undefined);
    await this.prefer(agentId, () => SessionPreferencesService.clearSession(this.deps.connection.id, agentId, key));
  }

  private async prefer(agentId: string, write: () => Promise<unknown>): Promise<void> {
    const written = this.pinning.then(async () => {
      await write();
      this.pins.set(agentId, await SessionPreferencesService.getAgentPreferences(this.deps.connection.id, agentId));
    });
    this.pinning = written.catch(() => undefined);
    await written;
    this.deps.changed();
  }

  started(session: string): void {
    this.outcomes.started(session);
    this.troubles.delete(session);
  }

  /** A message that waited could not go. */
  unsent(session: string, why: Say): void {
    this.outcomes.unsent(session, this.deps.now(), why);
  }

  /** Why the run may be about to fail. Not every backend names the run, and not every one repeats it at the end. */
  troubled(session: string, { message, runId }: Extract<SessionUpdate, { type: 'error' }>): void {
    this.troubles.set(session, { runId, text: message });
  }

  /** How the conversation stands now, unless nobody has to hear of it. `streamed`: what was there of the reply. */
  finished(session: string, update: Extract<SessionUpdate, { type: 'run_finished' }>, streamed?: string): Omit<Verdict, 'until'> | undefined {
    const { message, runId, stopReason, terminalMessage } = update;
    const trouble = this.troubles.get(session);
    this.troubles.delete(session);
    const notice = terminalMessage ?? (trouble && (trouble.runId ?? runId) === runId ? { role: 'system', text: trouble.text } : undefined);
    const reply = message?.content || (stopReason === 'cancelled' ? undefined : streamed);
    const failure = stopReason === 'error'
      ? (notice && failureOf(notice, this.deps.agentName())) ?? { say: 'stop.error' }
      : undefined;
    this.outcomes.finished(session, this.deps.now(), { reply, failure });
    if (stopReason === 'cancelled' || (!failure && (!reply?.trim() || isSilentReplyText(reply)))) return undefined;
    return this.outcomes.failed.get(session) ?? this.outcomes.verdicts.get(session)
      ?? { state: 'done', line: formatPreviewLine(reply) ?? '' };
  }
}
