import { sessionActivityAt, type SessionDescriptor } from '@clawket/agent-protocol';

import type { RosterConnectionGroup } from '../connection';

/** A list that was on its way when the phone made a conversation does not have it yet. */
const LATE_MS = 30_000;

/** What this phone made and removed, for as long as the list of the computer does not say so. */
export class Ours {
  private readonly made = new Map<string, { session: SessionDescriptor; at: number }>();
  private readonly removed = new Map<string, number>();
  private last?: { of: RosterConnectionGroup; group: RosterConnectionGroup };

  add(session: SessionDescriptor, at: number): void {
    this.made.set(session.key, { session, at });
    this.last = undefined;
  }

  remove(key: string, at: number): void {
    this.made.delete(key);
    this.removed.set(key, at);
    this.last = undefined;
  }

  /** The same object as before while nothing changed. */
  read(group: RosterConnectionGroup): RosterConnectionGroup {
    if (this.last?.of === group) return this.last.group;
    const listed = new Set(group.agents.flatMap(({ sessions }) => sessions.map(({ key }) => key)));
    for (const [key, { at }] of this.made) if (listed.has(key) || group.syncedAt >= at + LATE_MS) this.made.delete(key);
    const full = this.made.size || this.removed.size ? { ...group, agents: group.agents.map((summary) => ({
      ...summary,
      sessions: [
        ...[...this.made.values()].flatMap(({ session }) => (session.agentId === summary.agent.agentId ? session : [])),
        ...summary.sessions.filter((session) => !this.isGone(session)),
      ],
    })) } : group;
    this.last = { of: group, group: full };
    return full;
  }

  /** A channel can begin a conversation again under the key of one that was removed. */
  private isGone(session: SessionDescriptor): boolean {
    const at = this.removed.get(session.key);
    return at !== undefined && (sessionActivityAt(session) ?? 0) <= at;
  }
}
