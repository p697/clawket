import { useCallback, useEffect, useRef, useState } from 'react';
import type { NavigationContainerRefWithCurrent } from '@react-navigation/native';
import type { ConnectionRuntimeSnapshot } from '../connection';
import type { AppUpdateAnnouncement, AppUpdateAnnouncementEntry } from '../features/app-updates/releases';
import type { RootStackParamList } from '../navigation/root-stack';
import { analyticsEvents } from '../services/analytics/events';
import {
  markAppUpdateAnnouncementShown,
  primeAppUpdateAnnouncementBaseline,
  resolveLaunchAppUpdateAnnouncement,
} from '../services/app-update-announcement';
import type { PresentPaywall } from './paywall';

export type AnnouncementPresentation = Readonly<{
  announcement: AppUpdateAnnouncement;
  source: 'launch' | 'debug_preview';
  openedAtMs: number;
}>;

export function useAnnouncementState() {
  // `undefined` until the one-time cache has been read; `null` once nothing is due.
  const [launchAnnouncement, setLaunchAnnouncement] = useState<AppUpdateAnnouncement | null | undefined>(undefined);
  const [announcementPresentation, setAnnouncementPresentation] = useState<AnnouncementPresentation | null>(null);
  const [announcementVisible, setAnnouncementVisible] = useState(false);
  const announcementCloseActionRef = useRef<'dismiss' | 'continue' | 'entry'>('dismiss');
  const announcementFollowUpRef = useRef<AppUpdateAnnouncementEntry['action'] | null>(null);
  return {
    launchAnnouncement,
    setLaunchAnnouncement,
    announcementPresentation,
    setAnnouncementPresentation,
    announcementVisible,
    setAnnouncementVisible,
    announcementCloseActionRef,
    announcementFollowUpRef,
  };
}

/** Reads what this device has not announced yet, then shows, records and closes the What's New sheet. */
export function useAnnouncementActions({
  launchAnnouncement,
  setLaunchAnnouncement,
  announcementPresentation,
  setAnnouncementPresentation,
  setAnnouncementVisible,
  announcementCloseActionRef,
  announcementFollowUpRef,
}: ReturnType<typeof useAnnouncementState>, {
  connections,
  rootNavigationRef,
  openExternalUrl,
  presentPaywall,
}: Readonly<{
  connections: ConnectionRuntimeSnapshot;
  rootNavigationRef: NavigationContainerRefWithCurrent<RootStackParamList>;
  openExternalUrl: (url: string | null | undefined) => void;
  presentPaywall: PresentPaywall;
}>) {
  // A fresh install baselines the current version instead of announcing it; an
  // upgrade (connections already exist) reads what the device skipped.
  useEffect(() => {
    if (!connections.initialized || launchAnnouncement !== undefined) return;
    let cancelled = false;
    const hadConnections = connections.connections.length > 0;
    void (async () => {
      if (!hadConnections) await primeAppUpdateAnnouncementBaseline();
      const next = await resolveLaunchAppUpdateAnnouncement();
      if (!cancelled) setLaunchAnnouncement(next);
    })().catch(() => {
      if (!cancelled) setLaunchAnnouncement(null);
    });
    return () => {
      cancelled = true;
    };
  }, [connections.initialized, connections.connections.length, launchAnnouncement]);

  const presentAnnouncement = useCallback((
    announcement: AppUpdateAnnouncement,
    source: AnnouncementPresentation['source'],
  ) => {
    announcementCloseActionRef.current = 'dismiss';
    announcementFollowUpRef.current = null;
    setAnnouncementPresentation({ announcement, source, openedAtMs: Date.now() });
    setAnnouncementVisible(true);
    analyticsEvents.appUpdateAnnouncementShown({
      version: announcement.currentVersion,
      release_count: announcement.releases.length,
      entry_count: announcement.releases.reduce((total, release) => total + release.entries.length, 0),
      source,
    });
    // Marked as soon as it is on screen so a crash or kill never replays it.
    if (source === 'launch') void markAppUpdateAnnouncementShown(announcement.currentVersion);
  }, []);

  const closeAnnouncement = useCallback((action: 'dismiss' | 'continue' | 'entry') => {
    announcementCloseActionRef.current = action;
    setAnnouncementVisible(false);
  }, []);

  const handleAnnouncementEntryPress = useCallback((entry: AppUpdateAnnouncementEntry) => {
    if (entry.action.type === 'none') return;
    const presentation = announcementPresentation;
    if (presentation) {
      analyticsEvents.appUpdateAnnouncementEntryTapped({
        version: presentation.announcement.currentVersion,
        entry: entry.id,
        action: entry.action.type,
      });
    }
    announcementFollowUpRef.current = entry.action;
    closeAnnouncement('entry');
  }, [announcementPresentation, closeAnnouncement]);

  // Runs after the sheet has fully dismissed so a paywall or link never stacks on it.
  const handleAnnouncementAfterClose = useCallback(() => {
    const presentation = announcementPresentation;
    const followUp = announcementFollowUpRef.current;
    announcementFollowUpRef.current = null;
    setAnnouncementPresentation(null);
    if (presentation) {
      analyticsEvents.appUpdateAnnouncementClosed({
        version: presentation.announcement.currentVersion,
        release_count: presentation.announcement.releases.length,
        source: presentation.source,
        action: announcementCloseActionRef.current,
        seconds_visible: Math.max(0, Math.round((Date.now() - presentation.openedAtMs) / 1_000)),
      });
    }
    if (followUp?.type === 'open_paywall') presentPaywall(followUp.feature, undefined, 'announcement');
    else if (followUp?.type === 'open_url') openExternalUrl(followUp.url);
    else if (followUp?.type === 'open_bridge_upgrade' && rootNavigationRef.isReady()) rootNavigationRef.navigate('BridgeUpgrade');
  }, [announcementPresentation, openExternalUrl, presentPaywall]);

  return { presentAnnouncement, closeAnnouncement, handleAnnouncementEntryPress, handleAnnouncementAfterClose };
}
