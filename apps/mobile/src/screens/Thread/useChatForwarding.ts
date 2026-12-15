import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Alert } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useTranslation } from 'react-i18next';
import { quoteAttribution, quoteWithProject, type MessageQuote } from '../../chat/messageQuote';
import { getConnectionRuntime, type ConnectionRuntimeSnapshot } from '../../connection';
import type { RootStackParamList } from '../../navigation/root-stack';
import type { UiMessage } from '../../types/chat';
import type { ForwardChoice } from './components/ForwardSheet';
import { forwardChats, forwardReview, sameChat, type ChatAccess, type ForwardTarget } from './forwardTargets';
import { messageBody } from './useQuotedReply';

type Route = NativeStackScreenProps<RootStackParamList, 'Thread'>;
type Options = Readonly<{
  owner: object;
  snapshot: ConnectionRuntimeSnapshot;
  navigation: Route['navigation'];
  params: Route['route']['params'];
  access: ChatAccess | null;
  focused: boolean;
  blocked: boolean;
  ready: boolean;
  accept?: (quote: MessageQuote) => boolean;
}>;
type Selection = Readonly<{
  owner: object;
  source: string;
  text: string;
  attribution: string;
  project?: string;
  targets: ForwardTarget[];
}>;

export function useChatForwarding(options: Options) {
  const { t } = useTranslation(['chat', 'common']);
  const { owner, snapshot, navigation, params, access, focused, blocked, ready, accept } = options;
  const { forwardDraft: incoming, connectionId } = params;
  const [selection, setSelection] = useState<Selection>();
  const unavailable = useCallback(() => Alert.alert(t('Choose a chat'), t('This chat is no longer available. Nothing was added.')), [t]);
  const eligible = focused && ready && !blocked && access && !incoming
    && snapshot.activeConnectionId === connectionId && snapshot.activeState === 'ready' && !snapshot.switching;
  // The long-press menu and sheet both close asynchronously. Discard late
  // callbacks when leaving the source or switching to another connection.
  const current = useRef<Options | null>(null);
  useLayoutEffect(() => {
    current.current = eligible ? options : null;
    return () => { current.current = null; };
  });
  // Most first conversations have no second recipient. Resolve this only
  // when the person opens a menu, never on a list render or keystroke.
  const canForward = useCallback(() => {
    const source = current.current;
    if (!source?.access || source.owner !== owner) return false;
    const live = getConnectionRuntime().getSnapshot();
    return live.activeAdapter === source.snapshot.activeAdapter
      && Boolean(forwardReview(live, source.access, source.params)?.targets.length);
  }, [owner]);
  const open = useCallback((message: UiMessage) => {
    const source = current.current;
    if (!source?.access || source.owner !== owner || (message.role !== 'user' && message.role !== 'assistant')
      || message.streaming || message.delivery || message.toolName) return;
    const text = messageBody(message);
    const live = getConnectionRuntime().getSnapshot();
    if (!text.trim() || live.activeAdapter !== source.snapshot.activeAdapter) return;
    const review = forwardReview(live, source.access, source.params);
    if (!review) return unavailable();
    if (!review.targets.length) return Alert.alert(t('Choose a chat'), t('No other chats can receive messages right now.'));
    setSelection({ owner, text, source: review.source, project: review.project,
      attribution: quoteAttribution(t, review.chat), targets: review.targets });
  }, [owner, t, unavailable]);
  const active = eligible && selection?.owner === owner ? selection : undefined;
  useEffect(() => {
    if (selection && !active) setSelection(undefined);
  }, [active, selection]);
  // Keep the list under the finger still as other Agents reply. Disappearing
  // recipients drop out and the whole binding is checked again on selection.
  const targets = useMemo(() => {
    if (!active || !access) return [];
    const review = forwardReview(snapshot, access, params);
    if (review?.source !== active.source) return [];
    const live = new Set(review.targets.map(item => item.identity));
    return active.targets.filter(item => live.has(item.identity));
  }, [active, access, params, snapshot]);
  const done = (choice?: ForwardChoice) => {
    const source = current.current;
    if (!active || !source?.access || source.owner !== active.owner) return;
    setSelection(undefined);
    if (!choice?.text.trim() || !active.targets.includes(choice.target)) return;
    const live = getConnectionRuntime().getSnapshot();
    const review = forwardReview(live, source.access, source.params);
    const target = live.activeAdapter === source.snapshot.activeAdapter && review?.source === active.source
      && review.targets.find(item => item.identity === choice.target.identity);
    if (!target) return unavailable();
    current.current = null;
    const attribution = quoteWithProject(active.attribution, !!choice.includeProject, active.project);
    navigation.push('Thread', {
      connectionId: target.connectionId, agentId: target.agentId, sessionKey: target.sessionKey, from: 'panel',
      forwardDraft: { identity: target.identity, text: choice.text, attribution },
    });
  };

  // The target can still be activating. Wait for its own restored draft and
  // re-check the live identity before the regular quote editor touches it.
  const consumed = useRef<typeof incoming>(undefined);
  const opened = useRef<typeof incoming>(undefined);
  useEffect(() => {
    if (!incoming || consumed.current === incoming) return;
    if (!focused && opened.current !== incoming) return;
    opened.current = incoming;
    const here = snapshot.activeConnectionId === connectionId;
    const failed = blocked || !focused || (here && (snapshot.activePairingRequired
      || snapshot.activeState === 'error' || snapshot.activeState === 'offline'));
    if (!failed && (!access || !here || snapshot.switching || snapshot.activeState !== 'ready' || !ready)) return;
    consumed.current = incoming;
    navigation.setParams({ forwardDraft: undefined });
    if (!focused) return;
    const live = getConnectionRuntime().getSnapshot();
    const valid = !failed && access && live.activeAdapter === snapshot.activeAdapter
      && forwardChats(live, access).some(item => sameChat(item, params) && item.identity === incoming.identity);
    if (!valid || !accept?.({ text: incoming.text, attribution: incoming.attribution })) unavailable();
  }, [incoming, focused, connectionId, access, blocked, snapshot, ready, navigation, params, accept, unavailable]);
  return {
    canForward,
    open: eligible ? open : undefined,
    sheet: active ? { targets, initialText: active.text, project: active.project, attribution: active.attribution, onDone: done } : undefined,
  };
}
