import { useCallback, useEffect, useMemo, useRef } from 'react';
import { getConnectionRuntime, type ConnectionRuntimeSnapshot } from '../connection';
import { useProEntitlement } from '../hooks/useProEntitlement';
import i18n from '../i18n';
import { analyticsEvents } from '../services/analytics/events';
import {
  canAddGatewayConnection,
  canUseAgent,
  canUseConnection,
  isGraceActive,
  type Entitlement,
} from '../utils/pro';
import { useDesktopSync } from '../web-access/desktop-sync';

/** Which connections and Agents this account may open, and what stays live because of it. */
export function useAccountAccess({ connections, isPro, accountPermissionsLoading, debugMode, foregroundEpoch }: Readonly<{
  connections: ConnectionRuntimeSnapshot;
  isPro: boolean;
  accountPermissionsLoading: boolean;
  debugMode: boolean;
  foregroundEpoch: number;
}>) {
  const {
    entitlement,
    loading: entitlementLoading,
    switching: freeConnectionSwitching,
    nextFreeConnectionSwitchAt,
    switchFreeConnection,
  } = useProEntitlement({
    registryReady: connections.initialized,
    isPro,
    subscriptionLoading: accountPermissionsLoading,
    connections: connections.connections,
    activeConnectionId: connections.activeConnectionId,
    registryFreeConnectionId: connections.freeConnectionId,
    roster: connections.roster,
    foregroundEpoch,
  });
  const permissionsLoading = accountPermissionsLoading || entitlementLoading;
  const canAddConnectionWithEntitlement = canAddGatewayConnection(
    connections.connections.length,
    entitlement,
  );
  useDesktopSync(connections.initialized && !debugMode && isPro && !permissionsLoading && canAddConnectionWithEntitlement);
  const canAccessConnection = useCallback((connectionId: string) => {
    const connection = connections.connections.find(({ id }) => id === connectionId);
    return Boolean(connection && canUseConnection(connection, entitlement));
  }, [connections.connections, entitlement]);
  // The connections this account may use stay live beside the active one. A
  // re-check of the subscription keeps the last answer instead of dropping them.
  const watchableConnectionIds = useMemo(() => connections.connections
    .filter((connection) => canUseConnection(connection, entitlement))
    .map(({ id }) => id), [connections.connections, entitlement]);
  useEffect(() => {
    if (permissionsLoading) return;
    getConnectionRuntime().setWatchableConnections(watchableConnectionIds);
  }, [permissionsLoading, watchableConnectionIds]);
  const canAccessRosterAgent = useCallback((connectionId: string, targetAgentId: string) => {
    const connection = connections.connections.find(({ id }) => id === connectionId);
    if (!connection) return false;
    if (entitlement.isPro) return true;
    const agent = connections.roster.find((group) => (
      group.connection.id === connectionId
    ))?.agents.find(({ agent: candidate }) => candidate.agentId === targetAgentId)?.agent;
    return Boolean(agent && canUseAgent(agent, connection, entitlement));
  }, [connections.connections, connections.roster, entitlement]);
  return {
    entitlement,
    entitlementLoading,
    freeConnectionSwitching,
    nextFreeConnectionSwitchAt,
    switchFreeConnection,
    permissionsLoading,
    canAddConnectionWithEntitlement,
    canAccessConnection,
    canAccessRosterAgent,
  };
}

/** The Pro grace period: its Roster banner, and one analytics event when it is seen and when it ends. */
export function useGraceBanner(entitlement: Entitlement, entitlementLoading: boolean) {
  const graceDaysLeft = isGraceActive(entitlement)
    ? Math.max(1, Math.ceil(((entitlement.graceUntil ?? entitlement.now) - entitlement.now)
      / (24 * 60 * 60 * 1_000)))
    : null;
  const rosterGraceBanner = graceDaysLeft === null ? undefined : {
    message: i18n.t('{{count}} days of Pro access left', {
      ns: 'common',
      count: graceDaysLeft,
    }),
    actionLabel: i18n.t('View Pro', { ns: 'common' }),
  };
  const graceAnalyticsRef = useRef<{
    graceUntil: number | null;
    wasActive: boolean | null;
    viewedFor: number | null;
  }>({ graceUntil: null, wasActive: null, viewedFor: null });
  useEffect(() => {
    if (entitlementLoading) return;
    const active = isGraceActive(entitlement);
    const previous = graceAnalyticsRef.current;
    if (active && entitlement.graceUntil !== null && previous.viewedFor !== entitlement.graceUntil) {
      analyticsEvents.graceBannerViewed({ days_left: graceDaysLeft ?? 1 });
      previous.viewedFor = entitlement.graceUntil;
    }
    if (previous.wasActive === true && !active) {
      analyticsEvents.graceExpired({ days_left: 0 });
    }
    previous.graceUntil = entitlement.graceUntil;
    previous.wasActive = active;
  }, [entitlement, entitlementLoading, graceDaysLeft]);
  return rosterGraceBanner;
}
