import type { FromHost, HostState, Up } from '@clawket/inbox';
import { judge } from '@clawket/inbox/judge';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { useAppServices } from '../app/services-context';
import { resolveAttachmentOnlyFallbackKey } from '../chat/chatControllerUtils';
import { preparePendingImagesForSend } from '../chat/preparePendingImagesForSend';
import { getConnectionRuntime } from '../connection';
import { accessOf, PhoneSources } from '../inbox-source';
import { analyticsEvents } from '../services/analytics/events';
import { useManualSessions } from '../services/manual-sessions';
import { picture } from './media';
import { useUnits, withLinks } from '../link/slots';
import { hasAssistants, sourceIdOf } from '../inbox-source/ids';
import { Assistants } from './assistants';
import { SourceSession } from './source-session';

const NO_PRINTS: ReadonlyMap<string, string> = new Map();

/** One broker across page reloads. The 3.x coordinator remains the sole owner of the actual sockets. */
export function useSourceHost(send: (message: FromHost) => void, online: boolean, active: boolean) {
  const {
    connections, entitlement, permissionsLoading, translate, rootNavigationRef, activeRouteName,
    canAddSettingsConnection, nextFreeConnectionSwitchAt,
  } = useAppServices();
  const manualSessions = useManualSessions();
  const legacy = useMemo(() => accessOf({
    loading: permissionsLoading || !connections.initialized,
    entitlement,
    canAdd: canAddSettingsConnection,
    nextSwitch: nextFreeConnectionSwitchAt ?? undefined,
    roster: connections.roster,
    manualSessions,
  }), [connections.initialized, connections.roster, entitlement, permissionsLoading, manualSessions,
    canAddSettingsConnection, nextFreeConnectionSwitchAt]);

  const units = useUnits();
  const [prints, setPrints] = useState<ReadonlyMap<string, string>>();
  // Without a linked computer that stands in for one of them, nobody asks for a fingerprint.
  const matching = units?.some(unit => unit.replaces.length);
  useEffect(() => {
    if (!matching || !connections.initialized) return;
    let cancelled = false;
    const runtime = getConnectionRuntime();
    const entries = connections.connections.map(async ({ id }) => ({
      id: sourceIdOf(id), fp: await runtime.fingerprintOf(id).catch(() => undefined),
    }));
    void Promise.all(entries).then(values => {
      if (!cancelled) setPrints(new Map(values.flatMap(({ id, fp }) => fp ? [[id, fp] as const] : [])));
    });
    return () => { cancelled = true; };
  }, [matching, connections.initialized, connections.connections]);
  const access = useMemo(() => withLinks(legacy, entitlement.freeConnectionId, units ?? [], prints ?? NO_PRINTS, manualSessions),
    [legacy, entitlement.freeConnectionId, units, prints, manualSessions]);

  const covers = useRef(new Map<string, string[]>());
  const clearCovers = useCallback(() => {
    covers.current.clear();
    getConnectionRuntime().setCoveredConnections(new Set());
  }, []);
  const [sources, setSources] = useState<HostState['sources']>([]);
  const current = useRef<{ phone: PhoneSources; page: SourceSession } | null>(null);
  const [assistants] = useState(() => new Assistants());
  const dispatch = useRef({ send, translate });
  useLayoutEffect(() => { dispatch.current = { send, translate }; }, [send, translate]);
  useLayoutEffect(() => {
    const page = new SourceSession((m) => dispatch.current.send(m), picture);
    const phone = new PhoneSources(getConnectionRuntime(), {
      judge,
      report: analyticsEvents,
      send: {
        // Attachments from the page are already prepared by the native picker, with no file URI.
        prepare: async (images) => images.every((image) => !image.uri && image.base64)
          ? [...images] : (await preparePendingImagesForSend([...images])).images,
        wordless(images) {
          const key = resolveAttachmentOnlyFallbackKey(images);
          return key ? dispatch.current.translate(key, { ns: 'chat' }) : '';
        },
      },
    });
    current.current = { phone, page };
    const list = () => {
      const ids = new Map(getConnectionRuntime().getSnapshot().connections
        .flatMap(({ backendKind, id }) => hasAssistants(backendKind) ? [[sourceIdOf(id), id] as const] : []));
      const all = phone.all();
      const coding = all.filter(({ id }) => !ids.has(id));
      assistants.use(new Map(all.flatMap((source) => ids.has(source.id) ? [[ids.get(source.id)!, source] as const] : [])));
      page.use(coding);
      setSources(coding.map(({ id }) => ({ id, kind: 'connection' })));
    };
    const off = phone.subscribe(list);
    list();
    return () => {
      current.current = null;
      clearCovers();
      off();
      assistants.use(new Map());
      page.reset();
      phone.dispose();
    };
  }, []);

  // In particular, remembering a session the free account just created lets its first message go.
  useLayoutEffect(() => current.current?.phone.surround({ access, online }), [access, online]);
  useEffect(() => assistants.front(active), [assistants, active]);
  const route = rootNavigationRef.isReady() ? rootNavigationRef.getCurrentRoute() : undefined;
  const nativeId = (activeRouteName === 'Thread' || activeRouteName === 'AgentSettings' || activeRouteName === 'AgentSettingsSection')
    && route?.params && 'connectionId' in route.params ? route.params.connectionId : undefined;
  useLayoutEffect(() => {
    if (nativeId) return current.current?.phone.broker.pin(nativeId);
  }, [nativeId]);
  const receive = useCallback((m: Up) => {
    if (m.t !== 'link/state') return current.current?.page.receive(m) ?? false;
    const ids = connections.connections
      .filter(({ id, backendKind }) => m.up && m.covered?.includes(sourceIdOf(id)) && m.agents.includes(backendKind)
        && !hasAssistants(backendKind))
      .map(({ id }) => id);
    if (ids.length) covers.current.set(m.id, ids);
    else covers.current.delete(m.id);
    getConnectionRuntime().setCoveredConnections(new Set([...covers.current.values()].flat()));
    return true;
  }, [connections.connections]);
  const reset = useCallback(() => {
    clearCovers();
    current.current?.page.reset();
  }, [clearCovers]);
  return {
    sources, access, receive, reset, assistants,
    /** Fingerprints of the 3.x pairings, by source. Absent until they have been worked out. */
    prints: matching === false ? NO_PRINTS : prints,
  };
}
