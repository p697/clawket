import { useEffect, useMemo, useRef, useState } from 'react';
import type { ConnectionRuntimeSnapshot, RosterConnectionGroup } from '../connection';
import type { RootStackParamList } from '../navigation/root-stack';
import { buildRosterRows } from '../screens/Roster';
import { analyticsEvents } from '../services/analytics/events';
import { SessionPreferencesService, type AgentRosterPreferences } from '../services/session-preferences';

/** Pins and other per-Agent list preferences, read again whenever the set of Agents changes. */
export function useRosterPreferences(roster: ReadonlyArray<RosterConnectionGroup>) {
  const [pinnedSessionKeys, setPinnedSessionKeys] = useState<Readonly<
    Record<string, ReadonlyArray<string>>
  >>({});
  const [agentPreferences, setAgentPreferences] = useState<Readonly<
    Record<string, AgentRosterPreferences>
  >>({});

  const preferenceScopes = useMemo(() => roster.flatMap((group) => (
    group.agents.map(({ agent }) => ({
      connectionId: group.connection.id,
      agentId: agent.agentId,
    }))
  )), [roster]);

  useEffect(() => {
    let active = true;
    void Promise.all(preferenceScopes.map(async ({ connectionId, agentId }) => {
      const preferences = await SessionPreferencesService.getAgentPreferences(connectionId, agentId);
      return [`${connectionId}:${agentId}`, preferences] as const;
    })).then((entries) => {
      if (!active) return;
      setAgentPreferences(Object.fromEntries(entries));
      setPinnedSessionKeys(Object.fromEntries(entries.map(([scope, preferences]) => (
        [scope, preferences.pinnedSessionKeys] as const
      ))));
    });
    return () => {
      active = false;
    };
  }, [preferenceScopes]);

  return { pinnedSessionKeys, setPinnedSessionKeys, agentPreferences, setAgentPreferences };
}

/** Counts one view each time the Roster comes to the front with its rows known. */
export function useRosterViewedAnalytics({ connections, activeRouteName, pinnedSessionKeys, agentPreferences, canAccessRosterAgent }: Readonly<{
  connections: ConnectionRuntimeSnapshot;
  activeRouteName: keyof RootStackParamList | null;
  canAccessRosterAgent: (connectionId: string, targetAgentId: string) => boolean;
}> & Pick<ReturnType<typeof useRosterPreferences>, 'pinnedSessionKeys' | 'agentPreferences'>): void {
  const rosterViewTrackedRef = useRef(false);
  const rosterAnalyticsRows = useMemo(() => buildRosterRows(connections.roster, {
    pinnedSessionKeys,
    agentPreferences,
    canAccessAgent: canAccessRosterAgent,
  }), [agentPreferences, canAccessRosterAgent, connections.roster, pinnedSessionKeys]);

  useEffect(() => {
    if (activeRouteName !== 'Roster') {
      rosterViewTrackedRef.current = false;
      return;
    }
    if (
      rosterViewTrackedRef.current
      || !connections.initialized
      || (connections.connections.length > 0 && connections.roster.length === 0)
    ) {
      return;
    }
    rosterViewTrackedRef.current = true;
    analyticsEvents.rosterViewed({
      connection_count: connections.connections.length,
      agent_count: connections.roster.reduce((total, group) => total + group.agents.length, 0),
      pinned_count: rosterAnalyticsRows.filter((row) => row.kind === 'pinned_session').length,
      unread_count: connections.roster.reduce((total, group) => (
        total + group.agents.reduce((subtotal, summary) => subtotal + summary.unreadCount, 0)
      ), 0),
      attention_count: connections.roster.reduce((total, group) => (
        total + group.agents.reduce((subtotal, summary) => subtotal + summary.attentionCount, 0)
      ), 0),
    });
  }, [
    activeRouteName,
    connections.connections.length,
    connections.initialized,
    connections.roster,
    rosterAnalyticsRows,
  ]);
}
