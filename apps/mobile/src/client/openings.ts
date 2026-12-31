import { itemKey, splitKey, type Open } from '@clawket/inbox';
import { useEffect } from 'react';

import { useAppServices } from '../app/services-context';
import { hasAssistants, sourceIdOf } from '../inbox-source/ids';
import type { Face } from './face';
import type { PageStore } from './kept';
import type { Way } from './open-queue';
import { openPage } from './pages';

/** Decides who opens what comes from outside: the page has the coding Agents, the shell the assistants. */
export function useOpenings({ drop, face, hasPage, onUnavailable, open, prints, store }: {
  drop: () => void;
  face?: Face;
  /** This phone can run the page. */
  hasPage: boolean;
  onUnavailable: () => void;
  open: boolean;
  prints?: ReadonlyMap<string, string>;
  store: Pick<PageStore, 'list'>;
}) {
  const services = useAppServices();
  const {
    activeRouteName, announcementVisible, classic, connections, navigationReady, openings, paywallVisible, permissionsLoading, rootNavigationRef,
  } = services;
  const isCovered = paywallVisible || announcementVisible;
  const isBusy = !navigationReady || !connections.initialized || permissionsLoading || isCovered;

  /** The 3.x pairing with the same Agent on the same computer. The page leaves that Agent to the shell. */
  function pairingOf(source: string, agent: string): string | undefined | 'unknown' {
    const known = store.list(source)?.host.replaces?.filter((one) => one.agent === agent) ?? [];
    if (known.length && (!prints || !connections.initialized)) return 'unknown';
    return connections.connections.map(({ id }) => sourceIdOf(id)).find((id) => known.some(({ fp }) => prints?.get(id) === fp));
  }

  function route(what: Open): Way {
    const way = wayOf(what);
    // Say so once and let the next one through: waiting for a page that cannot come would block them all.
    return way !== 'page' || hasPage ? way : isBusy ? 'wait' : onUnavailable;
  }

  function wayOf(what: Open): Way {
    if (face !== 'home') return 'page';
    if (what.do === 'home') {
      return isBusy ? 'wait' : () => {
        drop();
        if (rootNavigationRef.isReady()) rootNavigationRef.navigate('Roster');
      };
    }
    const parts = what.do === 'conv' ? splitKey(what.key) : undefined;
    if (!parts || !hasAssistants(parts.agent as Parameters<typeof hasAssistants>[0])) return 'page';
    const source = pairingOf(parts.source, parts.agent);
    if (!source) return 'page';
    if (isBusy || source === 'unknown') return 'wait';
    return () => {
      drop();
      openPage(services, { name: 'thread', key: itemKey(source, parts.inner), ...(what.do === 'conv' && what.draft && { draft: what.draft }) });
    };
  }

  const isResting = (face === 'home' || face === 'list') && !open && activeRouteName === 'Roster' && !isCovered
    && !classic.sessionPanelVisible && !classic.archivesVisible && !classic.exportTarget;
  useEffect(() => openings?.shell(route, isResting));
  // Between a render and that effect the queue still has the route of the last one.
  return { isResting, wantsPage: !!openings?.first && !openings.waitingForShare && route(openings.first) === 'page' };
}
