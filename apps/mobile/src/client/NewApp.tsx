import React, { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { applicationId } from 'expo-application';
import Animated, { useAnimatedStyle } from 'react-native-reanimated';
import type { WebView } from 'react-native-webview';
import type { HostState } from '@clawket/inbox';

import { LaunchLoading } from '../app/launch-loading';
import { useAppServices } from '../app/services-context';
import { divisionOf, ReservedRegions } from '../components/ui/ReservedRegions';
import { isClientDemoEnabled } from '../config/public';
import { hasAssistants } from '../inbox-source/ids';
import { useSavedLinks } from '../link/use-links';
import { useAppTheme } from '../theme';
import { showNoticeAlert } from '../utils/notice-alert';
import { PhoneBridge } from './bridge';
import { ClientFailure } from './ClientFailure';
import { ClientPage, type Failure } from './ClientPage';
import { EdgePull } from './EdgePull';
import { useEnvironment } from './environment';
import { computerChats, faceOf, nativePrints, type Face } from './face';
import { PageStore } from './kept';
import { useLayer } from './layer';
import { importShare } from './media';
import { useNativeActions } from './native-actions';
import { useNotices } from './notices';
import { useOpenings } from './openings';
import { pageStore } from './page-disk';
import { Recovery, type PageInfo } from './recovery';
import type { ClientShell } from './shell';
import { useSourceHost } from './source-host';
import { useVoiceActions } from './voice';

const android = Platform.OS === 'android';
/** The home has been drawn, and has had time to answer a first touch. */
const IDLE_MS = 1_000;
/** The splash waits this long at most for what a notification opens. */
const OPENING_MS = 1_500;
/** A native page slides in over the home. */
const SLIDE_MS = 400;
/** A conversation is open. The page can wait, though not for ever: it keeps the links of the computers. */
const BUSY_MS = 8_000;
const newRun = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('');
const reveal = () => { if (android) (require('./android-start') as typeof import('./android-start')).show(); };

// Give the WebView a native commit before loading the other screens. They can initialize while WebKit starts.
function NativePages({ shell }: { shell: ClientShell }) {
  const [mounted, setMounted] = useState(shell.face !== 'chats' || shell.isNew);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setMounted(true));
    return () => cancelAnimationFrame(frame);
  }, []);
  if (!mounted) return null;
  const { PhoneNavigator } = require('../app/ClassicApp') as typeof import('../app/ClassicApp');
  return <PhoneNavigator shell={shell} />;
}

/**
 * The 4.0 phone client. The native stack lies on top with the home of the assistants at its root. The page with
 * the chats of the computers lies beneath, made only once somebody needs it.
 */
export function NewApp({ page }: { page: PageInfo | null }) {
  const services = useAppServices();
  const { activeRouteName, connections, openings } = services;
  const { theme } = useAppTheme();
  const [recovery, setRecovery] = useState(() => new Recovery());
  const [attempt, setAttempt] = useState(0);
  const [broken, setBroken] = useState(false);
  const [division, setDivision] = useState<HostState['insets']['division']>();
  const environment = useEnvironment(division);
  const { active, values } = environment;
  const saved = useSavedLinks();
  const { links } = saved;
  const { initialized } = connections;

  const [demoRequested, setDemoRequested] = useState(() => isClientDemoEnabled(__DEV__, applicationId));
  const demo = page !== null && demoRequested && !openings?.pending && connections.connections.length === 0 && !links?.length;
  const leaveDemo = useCallback(() => setDemoRequested(false), []);
  useEffect(() => { if (!demo && demoRequested) leaveDemo(); }, [demo, demoRequested, leaveDemo]);

  const [store] = useState(pageStore);
  const [sample] = useState(() => new PageStore({ read: () => null, write: () => {} }));
  const [before] = useState(() => store.shell());
  const face = faceOf({
    connections: initialized ? connections.connections : undefined, demo, hasPage: page !== null, remembered: before.face as Face | undefined,
  });

  const view = useRef<WebView>(null);
  const bridge = useMemo(() => new PhoneBridge(page?.uri ?? '', android, newRun(), js => view.current?.injectJavaScript(js)), [page?.uri, attempt, demo]);
  // Keep connection coordination alive across process deaths. Only its per-page subscriptions reset.
  const sources = useSourceHost(bridge.send, values.online, active);
  const facts = useSyncExternalStore(sources.assistants.subscribe, sources.assistants.now);
  const native = useNativeActions(bridge.send, sources.access);
  const voice = useVoiceActions(bridge.send, !demo);
  const pushes = useNotices(openings, sources.access, values.language, active, !demo, bridge.send);
  useEffect(() => { if (links && !demo) openings?.setLinks(links, importShare); }, [links, openings, demo]);

  // The badge of the app counts what waits here and on the computers.
  const [mine, setMine] = useState(before.mine);
  const coding = connections.connections.some(({ backendKind }) => !hasAssistants(backendKind));
  const hasComputers = !!links?.length || coding;
  const asking = useMemo(() => [...facts.values()].reduce((sum, { items }) => (
    sum + items.filter(({ mine: isMine, state }) => isMine && (state === 'ask' || state === 'allow')).length), 0), [facts]);
  const pushed = useRef(pushes);
  pushed.current = pushes;
  // Until every connection has said something, the badge of the last time stands.
  const isCounted = initialized && links !== undefined && !demo && [...facts.values()].every(({ down }) => down !== 'starting');
  useEffect(() => {
    if (isCounted) pushed.current.receive({ v: 1, run: '', t: 'badge', n: (hasComputers ? mine : 0) + asking });
  }, [isCounted, hasComputers, mine, asking, pushes.can.notify]);
  const notices: typeof pushes = {
    ...pushes,
    receive: (m) => {
      if (m.t !== 'badge') return pushes.receive(m);
      setMine(m.n);
      return true;
    },
  };

  const layer = useLayer();
  const { drop, enter, leave, open } = layer;
  const atRoot = activeRouteName === null || activeRouteName === 'Roster';
  const sayUnavailable = useCallback(() => showNoticeAlert(services.translate('Chats on your computers', { ns: 'common' }),
    services.translate('The chats on your computers can’t open right now. Try again in a moment.', { ns: 'common' })), [services.translate]);
  const { isResting, wantsPage } = useOpenings({ drop, face, hasPage: page !== null, onUnavailable: sayUnavailable, open, prints: sources.prints, store });
  // Until everything is known the page of the last time is drawn, with what it had.
  const isNew = initialized && links !== undefined && !demo && !hasComputers && !connections.connections.length && !openings?.pending;

  useEffect(() => { if (initialized && face && !demo) store.keepShell({ ...(!isNew && { face }), mine }); }, [store, initialized, face, demo, isNew, mine]);
  // The last launch had something to show. Everything has been removed since.
  const started = useRef(false);
  useEffect(() => {
    if (started.current || demo || !initialized || !links || !services.navigationReady || !activeRouteName) return;
    started.current = true;
    if (isNew && activeRouteName === 'Roster') {
      services.rootNavigationRef.reset({ index: 0, routes: [{ name: 'Onboarding', params: { presentation: 'root' } }] });
    }
  }, [demo, initialized, links, isNew, services.navigationReady, services.rootNavigationRef, activeRouteName]);

  const [isMade, make] = useState(false);
  const isNeeded = demo || wantsPage || open || (face === 'chats' && (!initialized || !links || hasComputers || (atRoot && !isNew)));
  const isUseful = hasComputers || saved.failed || !!connections.activeAdapter?.linkUpgrade;
  useEffect(() => { if (isNeeded) make(true); }, [isNeeded]);
  useEffect(() => {
    if (isMade || !isUseful || !active || !activeRouteName) return;
    const timer = setTimeout(() => make(true), isResting ? IDLE_MS : BUSY_MS);
    return () => clearTimeout(timer);
  }, [isMade, isUseful, active, isResting, activeRouteName]);

  const failed = useCallback((cause: Failure) => {
    if (cause === 'silent' && saved.failed) saved.read();
    if (recovery.retry(Date.now(), cause)) return setAttempt(n => n + 1);
    setBroken(true);
    drop();
  }, [drop, recovery, saved.failed, saved.read]);
  const retry = useCallback(() => {
    saved.read();
    setRecovery(new Recovery());
    setAttempt(n => n + 1);
    setBroken(false);
    make(true);
  }, [saved.read]);
  const openComputers = useCallback(() => {
    if (!broken) return enter();
    // The next touch may already find it.
    retry();
    sayUnavailable();
  }, [broken, enter, retry, sayUnavailable]);
  // It was asked for from outside, so it opens by itself. Once is enough: the user may turn back.
  const isCalled = wantsPage && face === 'home';
  const [hasShown, setShown] = useState(false);
  const isOffRoot = useRef(false);
  useEffect(() => {
    if (!isCalled) return;
    if (broken) retry();
    isOffRoot.current = true;
    enter(!hasShown);
  }, [isCalled]);
  useEffect(() => {
    // A launch opens the page before it is known where the native screens stand.
    if (!isOffRoot.current || activeRouteName === null) return;
    isOffRoot.current = false;
    if (activeRouteName !== 'Roster') services.rootNavigationRef.navigate('Roster');
  }, [isCalled, activeRouteName]);
  // The chats are the home now, or there are none left to show.
  useEffect(() => { if (face !== 'home') drop(); }, [face, drop]);

  const [listed, relist] = useReducer((n: number) => n + 1, 0);
  const home = useMemo<ClientShell['home']>(() => ({
    facts,
    labels: new Map(connections.connections.map(({ id, label }) => [id, label])),
    computers: page && links ? computerChats({ connections: connections.connections, links, mine, prints: sources.prints, store }) : undefined,
    online: values.online,
    onOpenComputers: openComputers,
  }), [facts, connections.connections, page, links, mine, sources.prints, store, values.online, openComputers, listed]);

  const [back, setBack] = useState(false);
  const shown: Face | undefined = broken && face === 'chats' && initialized && connections.connections.length > 0 ? 'list' : face;
  const above = JSON.stringify(face === 'home' ? nativePrints(connections.connections, sources.prints) : undefined);
  const nested = useMemo(() => above ? JSON.parse(above) as string[] : undefined, [above]);
  const isFront = atRoot && (shown === 'chats' || ((open || isCalled) && shown === 'home'));
  const failure = broken && isFront;
  // A launch into the chats draws the page at once. Everything else waits until it is known what to draw.
  const isKnown = shown === 'chats' && !initialized ? true : shown !== undefined && initialized && (links !== undefined || saved.failed);
  // What a notification opens is the first thing to see, not the home it lies above.
  const isNative = isKnown && (shown !== 'chats' || isNew);
  const isOpening = !pushes.taken || !!openings?.first;
  useLayoutEffect(() => {
    if (hasShown || !isNative || (open && !isMade)) return;
    if (open || (!isOpening && atRoot)) return setShown(true);
    const timer = setTimeout(() => setShown(true), isOpening ? OPENING_MS : SLIDE_MS);
    return () => clearTimeout(timer);
  }, [hasShown, isNative, open, isMade, isOpening, atRoot]);
  useLayoutEffect(() => { if ((isNative && hasShown && !open) || failure) reveal(); }, [isNative, hasShown, open, failure]);
  const { placed, progress, reduceMotion } = layer;
  const beneath = useAnimatedStyle(() => ({
    transform: [{ translateX: reduceMotion || nested === undefined ? 0 : (1 - progress.value) * PARALLAX }],
  }), [nested === undefined, reduceMotion]);
  return (
    <View style={[styles.root, { backgroundColor: theme.colors.canvas }]}>
      {/* Always there, so that a page made later cannot detach the native screens above it. */}
      <Animated.View collapsable={false} style={[StyleSheet.absoluteFill, beneath]}
        accessibilityElementsHidden={!isFront} importantForAccessibility={isFront ? 'auto' : 'no-hide-descendants'}>
        {page && isMade && !broken ? (
          <ClientPage key={String(attempt) + String(demo)} demo={demo} leaveDemo={leaveDemo} page={page} failed={failed} view={view} bridge={bridge}
            sources={sources} native={native} voice={voice} notices={notices} environment={environment} store={demo ? sample : store} saved={saved}
            front={isFront} nested={nested} shows={face === 'chats' || !hasShown} onBack={setBack} onLeave={leave} onListed={relist} />
        ) : null}
        {failure ? <ClientFailure onRetry={retry} /> : null}
      </Animated.View>
      <ReservedRegions onRegionsChange={event => setDivision(divisionOf(event.nativeEvent))} />
      {isKnown && shown ? <NativePages shell={{ face: shown, isNew, home, open, placed, progress, reduceMotion }} /> : null}
      {(isKnown ? isNative && !hasShown && !open : !isMade) ? <View style={StyleSheet.absoluteFill}><LaunchLoading /></View> : null}
      {!android && isFront && open && !back ? <EdgePull layer={layer} /> : null}
    </View>
  );
}

/** How far the page comes along while the home moves away. */
const PARALLAX = 48;
const styles = StyleSheet.create({ root: { flex: 1 } });
