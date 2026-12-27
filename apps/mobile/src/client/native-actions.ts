import { slotId, useUnits } from '../link/slots';
import { splitKey, type Access, type FromHost, type HostCan, type Up } from '@clawket/inbox';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { useAppServices } from '../app/services-context';
import { sourceIdOf } from '../inbox-source/ids';
import type { ProFeature } from '../utils/pro';
import { MediaActions } from './media-actions';

const can: Partial<HostCan> = { camera: true, library: true, files: true, paste: true, save: true };

type Pending = { ask: string } & (
  | { t: 'pro'; shown: boolean }
  | { t: 'free'; id: string }
);

function feature(m: Extract<Up, { t: 'pro' }>, access: Access): ProFeature {
  switch (m.feature) {
    case 'sessionHistory':
    case 'agents':
    case 'gatewayConnections':
    case 'settingsMembershipPreview':
      return m.feature;
    case 'conversation': {
      const source = m.key && splitKey(m.key)?.source;
      return access.rules.some((r) => r.source === source) ? 'agents' : 'gatewayConnections';
    }
    default:
      return 'settingsMembershipPreview';
  }
}

/** A reload forgets the pending answer without dismissing a purchase or undoing a switch. */
export function useNativeActions(send: (message: FromHost) => void, access: Access) {
  const {
    connections, isPro, paywallVisible, presentPaywall, entitlement, resolveConnectionFreeSlot, switchToFreeConnection,
  } = useAppServices();
  const units = useUnits();
  const current = useRef<Pending | undefined>(undefined);
  const [media] = useState(() => new MediaActions());
  const reset = useCallback(() => {
    current.current = undefined;
    media.reset();
  }, [media]);
  useLayoutEffect(() => reset, [reset]);

  useLayoutEffect(() => {
    const p = current.current;
    if (!p) return;
    if (p.t === 'pro' && paywallVisible) p.shown = true;
    if (access.loading) return;
    if (p.t === 'pro' ? paywallVisible || !p.shown : entitlement.freeConnectionId !== p.id) return;
    current.current = undefined;
    // The page can open the conversation immediately in the callback. Update its rights first.
    send({ t: 'access', access });
    send({ t: 'answer', ask: p.ask, ok: true, r: p.t === 'pro' ? { open: isPro } : access });
  }, [send, access, paywallVisible, isPro, entitlement.freeConnectionId]);

  const receive = useCallback((m: Up): boolean => {
    if (media.receive(m, send)) return true;
    if (m.t === 'drop' && current.current?.ask === m.ask) {
      current.current = undefined;
      return true;
    }
    if ((m.t !== 'pro' && m.t !== 'free') || !m.ask) return false;
    const ask = m.ask;
    if (current.current || access.loading || paywallVisible) {
      send({ t: 'answer', ask, ok: false, code: 'busy' });
      return true;
    }
    if (m.t === 'pro') {
      if (presentPaywall(feature(m, access))) current.current = { t: 'pro', ask, shown: false };
      else send({ t: 'answer', ask, ok: true, r: { open: isPro } });
      return true;
    }
    const target = connections.connections.find((c) => sourceIdOf(c.id) === m.source && c.backendKind === m.agent);
    const linked = units?.find(u => u.source === m.source && u.agent === m.agent);
    const id = target?.id ?? (linked && slotId(linked));
    const slot = id && resolveConnectionFreeSlot(id);
    if (!id || !slot || slot.switching || !(slot.current || slot.switchAvailable)) {
      send({ t: 'answer', ask, ok: false, code: 'denied' });
    } else if (slot.current) {
      send({ t: 'answer', ask, ok: true, r: access });
    } else {
      const p: Pending = { t: 'free', id, ask };
      current.current = p;
      void switchToFreeConnection(id).then((ok) => {
        if (ok || current.current !== p) return;
        current.current = undefined;
        send({ t: 'answer', ask, ok: false, code: 'denied' });
      });
    }
    return true;
  }, [send, reset, media, access, units, connections.connections, isPro, paywallVisible, presentPaywall, resolveConnectionFreeSlot, switchToFreeConnection]);

  return { can, receive, reset };
}
