import { splitKey, type FromHost, type LinkRef, type Up } from '@clawket/inbox';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { PageStore } from '../client/kept';
import { useGatewayScanner } from '../contexts/GatewayScannerContext';
import { ManualSessions } from '../services/manual-sessions';
import { createdSession, pruneUnits, recordUnits, useUnits } from './slots';
import { readInvite } from '@clawket/link/invite';
import { parsePairingLink } from '../services/pairing-session';
import { phoneVault } from './vault';

export type SavedLinks = ReturnType<typeof useSavedLinks>;

/** The saved list is independent of 3.x registry initialization. Neither can prune the other's echoes. */
export function useSavedLinks() {
  const [links, setLinks] = useState<LinkRef[]>();
  const [failed, fail] = useState(false);
  const read = useCallback(() => {
    fail(false);
    void phoneVault.links().then((saved) => {
      setLinks(saved);
      return pruneUnits(saved.map((link) => link.id));
    }).catch(() => fail(true));
  }, []);
  useEffect(read, [read]);
  return { links, failed, read, setLinks };
}

/** The part of it that lives as long as one page. */
export function useLinks(send: (m: FromHost) => void, store: PageStore, { links, setLinks }: SavedLinks) {
  const { openGatewayScanner, connectPairingLink, connectScannedCode } = useGatewayScanner();
  const units = useUnits();
  const receipts = useRef(new Set<string>());
  const live = useRef(false);
  const pending = useRef(new Map<string, Up>());
  const scanning = useRef(false);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      pending.current.clear();
    };
  }, []);

  function receive(m: Up) {
    if (m.t === 'keep/outbox' && links?.length && units) {
      const seen = receipts.current;
      const current = new Set(m.outbox.map(echo => echo.nonce));
      for (const nonce of seen) if (!current.has(nonce)) seen.delete(nonce);
      for (const echo of m.outbox) {
        if (seen.has(echo.nonce)) continue;
        const entry = createdSession(echo, links, units);
        if (!entry) continue;
        seen.add(echo.nonce);
        void ManualSessions.remember(entry).catch(() => seen.delete(echo.nonce));
      }
      return false;
    }
    if (m.t === 'keep/draft' && links?.some(l => l.id === splitKey(m.key)?.source)) {
      store.draft(m.key, m.draft, false);
      return true;
    }
    if (m.t === 'keep/list' && m.list && links?.some(l => l.id === m.source)) {
      void recordUnits(m.source, m.list).catch(() => undefined);
      return false;
    }
    if (m.t === 'drop') return pending.current.delete(m.ask);
    if (m.t === 'link/save' || m.t === 'link/drop') {
      void (async () => {
        if (m.t === 'link/save') {
          await phoneVault.save(m.link);
          store.paired(m.link.id);
        } else {
          const previous = links?.find(link => link.id === m.id);
          if (previous) await AsyncStorage.setItem('clawket.link.removed.' + previous.pub, '1');
          await phoneVault.drop(m.id);
          if (links?.some((link) => link.id === m.id)) store.clear(m.id);
        }
        const saved = await phoneVault.links();
        if (m.t === 'link/drop') await pruneUnits(saved.map(link => link.id));
        setLinks(saved);
        if (live.current) send({ t: 'links', links: saved });
      })().catch(() => { /* No acknowledgement for an uncommitted link. Keep the current list. */ });
      return true;
    }
    if (m.t !== 'link/new' && m.t !== 'link/dh' && m.t !== 'scan') return false;
    const ask = m.ask;
    if (!ask || pending.current.has(ask)) return true;
    pending.current.set(ask, m);
    function answer(r?: unknown, code: 'cancelled' | 'denied' | 'busy' | 'failed' = 'failed') {
      if (!ask || pending.current.get(ask) !== m || !live.current) return;
      pending.current.delete(ask);
      send(r === undefined ? { t: 'answer', ask, ok: false, code } : { t: 'answer', ask, ok: true, r });
    }
    if (m.t === 'scan') {
      if (scanning.current) answer(undefined, 'busy');
      else {
        scanning.current = true;
        const finish = (value?: string, code: 'cancelled' | 'denied' = 'cancelled') => {
          scanning.current = false;
          answer(value, code);
        };
        const scan = async (value: string) => {
          if (pending.current.get(ask) !== m) { scanning.current = false; return; }
          if (readInvite(value)) return finish(value);
          // Existing QR payloads belong to the native claim and confirmation flow.
          if (parsePairingLink(value)) {
            await connectPairingLink(value);
            return finish();
          }
          if (await connectScannedCode(value)) return finish();
          finish(value);
        };
        const onRaw = (raw: string) => { void scan(raw.trim()).catch(() => finish()); };
        if (m.raw !== undefined) onRaw(m.raw);
        else openGatewayScanner({
          onRaw, onScanned: () => finish(),
          onCancel: () => finish(), onPermissionDenied: () => finish(undefined, 'denied'),
        });
      }
    } else {
      const operation = m.t === 'link/new' ? phoneVault.device(m.pub) : phoneVault.dh(m.link, m.pub);
      void operation.then(r => answer(r), () => answer());
    }
    return true;
  }
  return receive;
}
