import { useEffect, useRef } from 'react';
import type { AgentAdapter, ConnectionState, SessionDescriptor } from '@clawket/agent-protocol';
import i18n from '../i18n';
import { mapAdapterSessionUpdate, type AdapterChatUpdate } from './adapterUpdates';

export * from './adapterUpdates';

export type AdapterChatEventHandlers = {
  onState?: (state: ConnectionState, reason?: string) => void;
  onSessions?: (sessions: SessionDescriptor[]) => void;
  onUpdate?: (update: AdapterChatUpdate) => void;
};

export type UseAdapterChatEventsOptions = AdapterChatEventHandlers & {
  adapter: AgentAdapter | null | undefined;
  now?: () => number;
};

/** Subscribe once to the three AgentAdapter event channels and expose UI-ready updates. */
export function useAdapterChatEvents(options: UseAdapterChatEventsOptions): void {
  const handlersRef = useRef<AdapterChatEventHandlers>({
    onState: options.onState,
    onSessions: options.onSessions,
    onUpdate: options.onUpdate,
  });
  const nowRef = useRef(options.now ?? Date.now);

  handlersRef.current = {
    onState: options.onState,
    onSessions: options.onSessions,
    onUpdate: options.onUpdate,
  };
  nowRef.current = options.now ?? Date.now;

  useEffect(() => {
    const adapter = options.adapter;
    if (!adapter) return undefined;

    const offState = adapter.on('state', (state, reason) => {
      handlersRef.current.onState?.(state, reason);
    });
    const offSessions = adapter.on('sessions', (sessions) => {
      handlersRef.current.onSessions?.(sessions);
    });
    const offUpdate = adapter.on('update', (update) => {
      // List evidence is neither chat content nor transport health confirmation.
      if (update.type === 'session_activity_update') return;
      handlersRef.current.onUpdate?.(mapAdapterSessionUpdate(update, {
        now: nowRef.current,
        cancelledRunNotice: adapter.connection.backendKind === 'codex'
          && update.type === 'run_finished' && update.stopReason === 'cancelled'
          ? i18n.t('Reply stopped. Commands already running may continue.', { ns: 'chat' })
          : undefined,
      }));
    });

    handlersRef.current.onState?.(adapter.state);

    return () => {
      offState();
      offSessions();
      offUpdate();
    };
  }, [options.adapter]);
}
