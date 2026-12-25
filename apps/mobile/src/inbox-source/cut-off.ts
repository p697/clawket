import { sessionActivityAt, type SessionDescriptor } from '@clawket/agent-protocol';

import type { RosterConnectionGroup } from '../connection';
import { resolveCronRunSessionKey } from '../connection/adapters/cron-run-content';
import { isSubAgent } from './items';

type RosterAgentSummary = RosterConnectionGroup['agents'][number];

/** As many conversations as OpenClaw and Hermes are asked for. No other backend stops earlier. */
const FULL_LIST = 200;

const rowOf = (key: string): string => resolveCronRunSessionKey(key) ?? key;

/** Nobody tells any more what runs or waits there, except by events of its own. */
const quiet = (session: SessionDescriptor): SessionDescriptor => ({ ...session, hasActiveRun: false, attention: null });

/**
 * A conversation that fell off the end of a full list is still there. The page goes on showing it, and it may be
 * the one on screen, so it keeps its row until the computer lists it again or says that it is gone.
 */
export class CutOff {
  /** As it was told last. */
  private group?: RosterConnectionGroup;
  private whole?: { of: RosterConnectionGroup; current: boolean; group: RosterConnectionGroup };
  /** Newest first, by assistant. */
  private kept = new Map<string, readonly SessionDescriptor[]>();
  /** Of those, what the user had not seen. The computer's list no longer brings that. */
  private readonly unread = new Set<string>();
  private readonly dropped = new Set<string>();

  /**
   * `current`: the computer has just told it. A saved list says nothing about what is missing from it.
   * `isPerson`: OpenClaw lists its pinned ones first and the others by their last write.
   */
  read(group: RosterConnectionGroup, current: boolean, isPerson: boolean): RosterConnectionGroup {
    const { whole } = this;
    if (whole?.of === group && whole.current === current) return whole.group;
    if (current) this.compare(group, cutAtOf(group, isPerson));
    this.group = group;
    const full = [...this.kept.values()].some(({ length }) => length) ? { ...group, agents: group.agents.map((agent) => this.withKept(agent)) } : group;
    this.whole = { of: group, current, group: full };
    return full;
  }

  /** The user removed it or put it away: when it is not listed any more, that is why. */
  drop(session: string): void {
    this.dropped.add(session);
    this.whole = undefined;
  }

  /** The user took it out again. */
  restore(session: string): void {
    this.dropped.delete(session);
  }

  /** The user has seen it. */
  seen(session: string): void {
    if (this.unread.delete(session)) this.whole = undefined;
  }

  private withKept(summary: RosterAgentSummary): RosterAgentSummary {
    const kept = this.kept.get(summary.agent.agentId) ?? [];
    const unread = kept.flatMap(({ key }) => (this.unread.has(key) ? key : []));
    return { ...summary, sessions: [...summary.sessions, ...kept], unreadSessionKeys: [...summary.unreadSessionKeys ?? [], ...unread] };
  }

  private compare(group: RosterConnectionGroup, cutAt: number): void {
    const before = new Map(this.group?.agents.map((summary) => [summary.agent.agentId, summary]));
    this.kept = new Map(group.agents.map(({ agent: { agentId }, sessions }) => {
      const listed = new Set(sessions.map(({ key }) => rowOf(key)));
      for (const { key } of sessions) this.unread.delete(key);
      const { sessions: last = [], unreadSessionKeys = [] } = before.get(agentId) ?? {};
      const missing = [...last, ...this.kept.get(agentId) ?? []].filter((session) => (
        (sessionActivityAt(session) ?? 0) <= cutAt && !isSubAgent(session) && !this.dropped.has(session.key)));
      return [agentId, missing.flatMap((session) => {
        const row = rowOf(session.key);
        if (listed.has(row)) return [];
        listed.add(row);
        if (unreadSessionKeys.includes(session.key)) this.unread.add(session.key);
        return quiet(session);
      })];
    }));
  }
}

/** What was last written to no later than this may only have fallen off. Every conversation counts, also those without a row. */
function cutAtOf({ agents }: RosterConnectionGroup, isPerson: boolean): number {
  const lists = agents.map(({ sessions }) => sessions);
  if (lists.reduce((sum, { length }) => sum + length, 0) < FULL_LIST) return Number.NEGATIVE_INFINITY;
  const ends = isPerson ? lists.flatMap((sessions) => sessions.slice(-1)) : lists.flat();
  return Math.min(...ends.flatMap(({ updatedAt }) => updatedAt ?? []));
}
