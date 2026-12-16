import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useFocusEffect } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import * as Clipboard from 'expo-clipboard';
import { getConnectionRuntime, useConnections, connectOpenClawDirect, buildOpenClawDirectRecord,
  DirectConnectionInputError, classifyOpenClawDirectFailure, findOpenClawDirectConnection, type OpenClawDirectDraft } from '../../connection';
import { useProPaywall } from '../../contexts/ProPaywallContext';
import type { RootStackParamList } from '../../navigation/root-stack';
import type { OnboardingConnectedResult } from './OnboardingRoute';
import { OpenClawDirectScreen, type OpenClawDirectScreenProps } from './OpenClawDirectScreen';

type Props = NativeStackScreenProps<RootStackParamList, 'OpenClawDirect'> & {
  onConnected: (result: OnboardingConnectedResult) => void;
  onOpenPaywall: (reason: 'gatewayConnections', onContinue?: () => void) => void;
};
export function OpenClawDirectRoute({ navigation, onConnected, onOpenPaywall }: Props) {
  const runtime = useConnections();
  const { isPro } = useProPaywall();
  const [busy, setBusy] = useState(false);
  const [handshake, setHandshake] = useState<{ id: string; attempt: number }>();
  const [error, setError] = useState<OpenClawDirectScreenProps['error']>();
  const generation = useRef(0);
  const focused = useRef(false);
  const inFlight = useRef<number | null>(null);
  const target = useRef<string | undefined>(undefined);
  const retryId = useRef<string | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retire = useCallback(() => {
    ++generation.current;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const id = target.current;
    target.current = undefined;
    if (id && getConnectionRuntime().getSnapshot().activeConnectionId === id) {
      void getConnectionRuntime().pauseConnection(id).catch(() => {});
    }
  }, []);
  useFocusEffect(useCallback(() => {
    focused.current = true;
    return () => { focused.current = false; retire(); };
  }, [retire]));

  // submit started before this computer was known to the app. Use the
  // committed approval scan and permissions from the render after handshake.
  useEffect(() => {
    if (!handshake || !focused.current || handshake.attempt !== generation.current) return;
    setHandshake(undefined);
    const latest = getConnectionRuntime().getSnapshot();
    if (latest.activeConnectionId !== handshake.id || latest.activeState !== 'ready') {
      inFlight.current = null;
      setBusy(false);
      setError(latest.activeConnectionId === handshake.id && latest.activePairingRequired
        ? 'pairing_required' : classifyOpenClawDirectFailure(latest.error));
      return;
    }
    onConnected({ connectionId: handshake.id, backendKind: 'openclaw' });
  }, [handshake, onConnected]);

  const submit = useCallback((draft: OpenClawDirectDraft) => {
    if (inFlight.current !== null || !focused.current) return;
    try { buildOpenClawDirectRecord(draft); } catch (failure) {
      setError(failure instanceof DirectConnectionInputError ? failure.field : 'url');
      return;
    }
    const current = ++generation.current;
    const connect = async () => {
      if (!focused.current || current !== generation.current || inFlight.current !== null) return;
      inFlight.current = current;
      setBusy(true); setError(undefined);
      let completed = false;
      const isCurrent = () => focused.current && current === generation.current;
      timer.current = setTimeout(() => {
        if (!isCurrent()) return;
        const snapshot = getConnectionRuntime().getSnapshot();
        const pendingApproval = target.current && snapshot.activeConnectionId === target.current && snapshot.activePairingRequired;
        retire(); inFlight.current = null; setBusy(false); setError(pendingApproval ? 'pairing_required' : 'network');
      }, 30_000);
      try {
        const coordinator = getConnectionRuntime();
        const connection = await connectOpenClawDirect({
          runtime: coordinator, draft, retryConnectionId: retryId.current, isCurrent,
          onSaved: (saved) => { target.current = saved.id; retryId.current = saved.id; },
        });
        if (!isCurrent() || !connection) return;
        const snapshot = coordinator.getSnapshot();
        if (snapshot.activeConnectionId === connection.id && snapshot.activeState === 'ready') {
          // A completed Gateway handshake is required; a raw websocket open cannot finish setup.
          target.current = undefined;
          setHandshake({ id: connection.id, attempt: current });
          completed = true;
        } else {
          setError(snapshot.activeConnectionId === connection.id && snapshot.activePairingRequired
            ? 'pairing_required' : classifyOpenClawDirectFailure(snapshot.error));
        }
      } catch (failure) {
        if (isCurrent()) {
          const snapshot = getConnectionRuntime().getSnapshot();
          setError(failure instanceof DirectConnectionInputError ? failure.field
            : target.current && snapshot.activeConnectionId === target.current && snapshot.activePairingRequired
              ? 'pairing_required' : classifyOpenClawDirectFailure(failure));
        }
      } finally {
        // On success navigation removes this form. Re-enabling it here
        // would restore a token to the native field just before removal.
        if (!completed && inFlight.current === current) inFlight.current = null;
        if (isCurrent()) {
          if (timer.current) clearTimeout(timer.current);
          timer.current = null;
          if (!completed) setBusy(false);
        }
      }
    };
    if (runtime.connections.length > 0 && !isPro && !retryId.current) {
      // Reopening a failed free connection is a retry, not an additional Pro connection.
      inFlight.current = current; setBusy(true);
      void (async () => {
        let existing;
        try {
          existing = await findOpenClawDirectConnection({ runtime: getConnectionRuntime(), url: draft.url,
            isCurrent: () => focused.current && current === generation.current });
        } catch {
          if (focused.current && current === generation.current) setError('server');
          return;
        } finally {
          if (inFlight.current === current) inFlight.current = null;
          if (focused.current && current === generation.current) setBusy(false);
        }
        if (!focused.current || current !== generation.current) return;
        if (existing?.isFreeSlot) { retryId.current = existing.id; await connect(); }
        else onOpenPaywall('gatewayConnections', () => { void connect(); });
      })();
    } else { void connect(); }
  }, [isPro, onOpenPaywall, retire, runtime.connections.length]);

  // Roster and transport updates keep the route current for navigation.
  // The editable form needs only its own state and changes to its actions.
  return useMemo(() => (
    <OpenClawDirectScreen busy={busy} error={error} onSubmit={submit}
      onBack={() => { retire(); navigation.goBack(); }}
      onDraftChanged={(field) => {
        if (inFlight.current !== null) return;
        retire();
        setError((current) => current === 'url' || current === 'credential'
          ? current === field ? undefined : current
          : undefined);
      }}
      onCopyCommand={(command) => { void Clipboard.setStringAsync(command).catch(() => setError('server')); }} />
  ), [busy, error, navigation, retire, submit]);
}
