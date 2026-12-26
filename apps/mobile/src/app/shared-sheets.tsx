import React from 'react';
import type { AgentDescriptor } from '@clawket/agent-protocol';
import { AppUpdateAnnouncementSheet } from '../features/app-updates/AppUpdateAnnouncementSheet';
import { IncomingShareCoordinator } from '../features/sharing/IncomingShareCoordinator';
import { useAppServices } from './services-context';

/** The What's New sheet, at launch or previewed from the developer page. */
export function AnnouncementSheet(): React.JSX.Element {
  const {
    announcementPresentation,
    announcementVisible,
    bridgeUpgradeIds,
    closeAnnouncement,
    handleAnnouncementAfterClose,
    handleAnnouncementEntryPress,
  } = useAppServices();
  return (
    <AppUpdateAnnouncementSheet
      bridgeUpgradeAvailable={bridgeUpgradeIds.length > 0}
      visible={announcementVisible}
      announcement={announcementPresentation?.announcement ?? null}
      onClose={() => closeAnnouncement('dismiss')}
      onAfterClose={handleAnnouncementAfterClose}
      onContinue={() => closeAnnouncement('continue')}
      onEntryPress={handleAnnouncementEntryPress}
    />
  );
}

/** Something shared into the app from outside: pick an Agent, then hand it over. */
export function IncomingShares({ onConnect, onOpen }: Readonly<{
  onConnect: () => void;
  onOpen: (agent: AgentDescriptor, shareId: string) => void;
}>): React.JSX.Element {
  const {
    activeRouteName,
    announcementPresentation,
    canAccessConnection,
    canAccessRosterAgent,
    connections,
    navigationReady,
    paywallVisible,
    permissionsLoading,
    openings,
    presentPaywall,
  } = useAppServices();
  return (
    <IncomingShareCoordinator ready={navigationReady && !permissionsLoading && !paywallVisible && !announcementPresentation &&
      (!openings || openings.mayOfferShare || openings.waitingForShare || (activeRouteName === 'Thread' && !openings.pending))}
      onVisible={openings?.showShare} onNew={openings?.shareTarget}
      targets={connections.roster.flatMap((group) => group.agents.map((item) => item.agent))}
      resolvePlatform={(connectionId) => connections.connections.find((item) => item.id === connectionId)?.backendKind}
      onConnect={onConnect}
      onChoose={(agent, shareId, onHandedOff) => {
        const open = () => { onHandedOff(); onOpen(agent, shareId); };
        if (!canAccessRosterAgent(agent.connectionId, agent.agentId)) {
          presentPaywall(canAccessConnection(agent.connectionId) ? 'agents' : 'gatewayConnections', open);
        } else open();
      }} />
  );
}
