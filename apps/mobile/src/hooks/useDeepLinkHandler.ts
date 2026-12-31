import type { Open } from '@clawket/inbox';
import { readInvite } from '@clawket/link/invite';
import { useEffect, useRef } from 'react';
import * as Linking from 'expo-linking';
import { NavigationContainerRefWithCurrent } from '@react-navigation/native';
import {
  buildGatewayDefaultName,
  type AgentAdapter,
} from '@clawket/agent-protocol';
import { parseDeepLink, DeepLinkAction } from '../services/deepLinks';
import { findSessionOwners, type SessionOwner } from '../services/session-owner';
import { getConnectionRuntime } from '../connection';
import type { RootStackParamList } from '../navigation/root-stack';
import { useGatewayScanner } from '../contexts/GatewayScannerContext';
import { analyticsEvents } from '../services/analytics/events';
import i18n from '../i18n';
import { showNoticeAlert } from '../utils/notice-alert';

type AccessDeniedReason = 'gatewayConnections' | 'agents';

export type DeepLinkDeps = {
  rootNavigationRef: NavigationContainerRefWithCurrent<RootStackParamList>;
  activeAdapter?: AgentAdapter | null;
  activeConnectionId: string | null;
  navigationReady: boolean;
  /** The active Agent once its roster entry is known, with its main conversation. */
  agentTarget: { agentId: string; sessionKey: string; accessDeniedReason?: AccessDeniedReason | null } | null;
  /** The active connection is still about to list its conversations. */
  rosterSettling?: boolean;
  canAddConnection?: boolean;
  accessDeniedReason?: (connectionId: string, agentId: string) => AccessDeniedReason | null;
  onOpenPaywall?: (
    reason: AccessDeniedReason,
    onContinue?: () => void | Promise<void>,
  ) => void;
  openNew?: (open: Extract<Open, { do: 'new' }>) => void;
  openInvitation?: (address: string) => void;
  requestConfirmation: (request: DeepLinkConfirmationRequest) => void;
};

/**
 * Opens a conversation. An Agent link and a widget have something ready for the user
 * and do not ask first: nothing leaves the phone until the user sends it there.
 */
type ConversationAction = Extract<DeepLinkAction, { type: 'agent' | 'widget' | 'session' }>;

function isConversationAction(action: DeepLinkAction | null | undefined): action is ConversationAction {
  return action?.type === 'agent' || action?.type === 'widget' || action?.type === 'session';
}

/** The conversation a link names. Without one, it goes to the current Agent. */
function linkedSessionKey(action: ConversationAction): string | undefined {
  if (action.type === 'session') return action.key;
  return action.type === 'agent' ? action.sessionKey || undefined : undefined;
}

function currentOwners(key: string): SessionOwner[] {
  return findSessionOwners(getConnectionRuntime().getSnapshot().roster, key);
}

/** The one connection that has the conversation. Otherwise the user hears why nothing opens. */
function requireOwner(key: string): SessionOwner | null {
  const owners = currentOwners(key);
  if (owners.length === 1) return owners[0];
  showNoticeAlert(i18n.t('Could not open this conversation', { ns: 'common' }), i18n.t(owners.length
    ? 'More than one connection has this conversation. Open it from the list.'
    : 'None of your connections lists this conversation.', { ns: 'common' }));
  return null;
}

export type DeepLinkConfirmationRequest = Readonly<{
  action: Exclude<DeepLinkAction, { type: 'pair' | 'agent' | 'widget' }>;
  onConfirm: () => void;
}>;

const linkDraft = (text: string) => ({ id: `deeplink:${Date.now()}`, text });

function openLinkedSession(
  action: Extract<ConversationAction, { type: 'agent' | 'session' }>,
  deps: DeepLinkDeps,
  { connectionId, agentId, sessionKey }: SessionOwner,
  paid = false,
): void {
  const reason = paid ? null : deps.accessDeniedReason?.(connectionId, agentId);
  if (reason) {
    deps.onOpenPaywall?.(reason, () => {
      const owner = requireOwner(sessionKey);
      if (owner?.connectionId === connectionId) openLinkedSession(action, deps, owner, true);
    });
    return;
  }
  if (!deps.rootNavigationRef.isReady()) return;
  deps.rootNavigationRef.navigate('Thread', {
    connectionId,
    agentId,
    sessionKey,
    from: 'deeplink',
    ...(action.type === 'agent' ? { composerDraft: linkDraft(action.message) } : {}),
  });
}

async function executeAction(
  action: DeepLinkAction,
  deps: DeepLinkDeps,
): Promise<void> {
  const {
    rootNavigationRef,
    activeAdapter,
    activeConnectionId,
  } = deps;

  switch (action.type) {
    case 'agent':
    case 'widget': {
      if (!rootNavigationRef.isReady()) break;
      if (!activeConnectionId && deps.openNew && (action.type === 'widget' || !action.sessionKey)) {
        deps.openNew(action.type === 'widget' ? { do: 'new', ...(action.action !== 'chat' && { start: action.action }) }
          : { do: 'new', draft: action.message });
        break;
      }
      if (!activeConnectionId) {
        if (action.type === 'widget') rootNavigationRef.navigate('Onboarding', { presentation: 'modal' });
        else showNoticeAlert(i18n.t('Connection required', { ns: 'common' }), i18n.t('Connect to an Agent before sending this message.', { ns: 'common' }));
        break;
      }
      const linkedKey = linkedSessionKey(action);
      if (action.type === 'agent' && linkedKey) {
        const owner = requireOwner(linkedKey);
        if (owner) openLinkedSession(action, deps, owner);
        break;
      }
      const target = deps.agentTarget;
      if (!target) break;
      if (target.accessDeniedReason) {
        deps.onOpenPaywall?.(target.accessDeniedReason, () => {
          const current = getConnectionRuntime().getSnapshot();
          if (current.activeConnectionId !== activeConnectionId || (activeAdapter && current.activeAdapter !== activeAdapter)) return;
          return executeAction(action, { ...deps, agentTarget: { ...target, accessDeniedReason: null } });
        });
        break;
      }
      rootNavigationRef.navigate('Thread', {
        connectionId: activeConnectionId,
        agentId: target.agentId,
        sessionKey: target.sessionKey,
        from: 'deeplink',
        ...(action.type === 'widget' ? { shortcut: action.action } : { composerDraft: linkDraft(action.message) }),
      });
      break;
    }
    case 'session': {
      if (!activeConnectionId) {
        showNoticeAlert(i18n.t('Connection required', { ns: 'common' }), i18n.t('Connect to an Agent before opening this session.', { ns: 'common' }));
        break;
      }
      if (!requireOwner(action.key)) break;
      deps.requestConfirmation({
        action,
        onConfirm: () => {
          const owner = requireOwner(action.key);
          if (owner) openLinkedSession(action, deps, owner);
        },
      });
      break;
    }
    case 'config': {
      if (rootNavigationRef.isReady()) {
        rootNavigationRef.navigate('AccountSettings');
      }
      break;
    }
    case 'connect': {
      if (deps.canAddConnection === false) {
        deps.onOpenPaywall?.(
          'gatewayConnections',
          () => executeAction(action, { ...deps, canAddConnection: true }),
        );
        break;
      }
      const runtime = getConnectionRuntime();
      const url = action.url.trim();
      const auth = action.token || action.password
        ? {
          ...(action.token ? { token: action.token } : {}),
          ...(action.password ? { password: action.password } : {}),
        }
        : undefined;
      try {
        const saved = await runtime.upsertConnection({
          backendKind: 'openclaw',
          transportKind: 'custom',
          label: buildGatewayDefaultName({
            backendKind: 'openclaw',
            transportKind: 'custom',
            url,
            index: runtime.getSnapshot().connections.length + 1,
          }),
          url,
          ...(auth ? { auth } : {}),
        });
        await runtime.activate(saved.connection.id);
        analyticsEvents.gatewayConnectSaved({
          backend: 'openclaw',
          transport: 'custom',
          source: 'deeplink',
        });
      } catch {
        showNoticeAlert(i18n.t('Connection failed', { ns: 'common' }), i18n.t('Could not save this connection. Try again.', { ns: 'config' }));
      }
      break;
    }
    case 'pair':
      break;
  }
}

export function useDeepLinkHandler(deps: DeepLinkDeps) {
  const processedRef = useRef<{ url: string | null; initialConsumed: boolean; pending?: ConversationAction; pairing?: string } | null>(null);
  const { connectPairingLink } = useGatewayScanner();

  const pair = (url: string) => {
    // The pairing page shows progress and failure in place and opens the chat, so an open one takes the
    // link, and someone without a computer yet is taken there.
    const route = deps.rootNavigationRef.getCurrentRoute();
    if (route?.name === 'Onboarding' || !deps.activeConnectionId) {
      const params = route?.name === 'Onboarding' ? route.params as RootStackParamList['Onboarding'] : { presentation: 'modal' as const };
      deps.rootNavigationRef.navigate('Onboarding', { ...params, pairingUrl: url });
      return;
    }
    if (deps.canAddConnection === false) {
      deps.onOpenPaywall?.('gatewayConnections', async () => { await connectPairingLink(url); });
      return;
    }
    void connectPairingLink(url);
  };

  const flushPending = () => {
    const pairing = processedRef.current?.pairing;
    if (pairing && deps.navigationReady && deps.rootNavigationRef.isReady()) {
      delete processedRef.current!.pairing;
      pair(pairing);
    }
    const pending = processedRef.current?.pending;
    if (!pending || !deps.navigationReady || !deps.rootNavigationRef.isReady()) return;
    if (deps.activeConnectionId) {
      const key = linkedSessionKey(pending);
      // A conversation can be newer than the lists this phone kept.
      if (key ? deps.rosterSettling && currentOwners(key).length !== 1 : !deps.agentTarget) return;
    }
    delete processedRef.current!.pending;
    void executeAction(pending, deps);
  };
  const handleUrl = (url: string, initial = false) => {
    const previous = processedRef.current;
    if (initial && previous?.initialConsumed) return;
    processedRef.current = { ...previous, url, initialConsumed: initial || previous?.initialConsumed === true };
    if (deps.openInvitation && url.startsWith('https://web.clawket.ai/link#') && readInvite(url)) {
      if (previous?.url !== url || !initial) deps.openInvitation(url);
      return;
    }
    const action = parseDeepLink(url);
    // A new tap on a widget or link is intentional; replaying the launch URL is not.
    if (previous?.url === url && (initial || !isConversationAction(action))) return;

    if (!action) return;
    if (action.type === 'pair') {
      processedRef.current.pairing = action.url;
      flushPending();
      return;
    }

    if (isConversationAction(action)) { processedRef.current.pending = action; flushPending(); return; }
    delete processedRef.current.pending;

    deps.requestConfirmation({
      action,
      onConfirm: () => {
        void executeAction(action, deps);
      },
    });
  };

  useEffect(() => {
    flushPending();
    // Handle cold-start deep link
    let active = true;
    Linking.getInitialURL().then((url) => {
      if (active && url) handleUrl(url, true);
    }).catch(() => undefined);

    // Handle deep links while app is running
    const sub = Linking.addEventListener('url', ({ url }) => {
      handleUrl(url);
    });

    return () => { active = false; sub.remove(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    connectPairingLink,
    deps.activeAdapter,
    deps.activeConnectionId,
    deps.accessDeniedReason,
    deps.canAddConnection,
    deps.rosterSettling,
    deps.navigationReady,
    deps.agentTarget,
    deps.requestConfirmation,
    deps.rootNavigationRef,
    deps.onOpenPaywall,
    deps.openInvitation,
    deps.openNew,
  ]);
}
