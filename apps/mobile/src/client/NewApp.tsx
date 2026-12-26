import React, { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AppState, BackHandler, Platform, StyleSheet, View, type ViewProps } from 'react-native';
import { requireNativeViewManager } from 'expo-modules-core';
import { StatusBar } from 'expo-status-bar';
import { applicationId } from 'expo-application';
import { isClientDemoEnabled } from '../config/public';
import { WebView } from 'react-native-webview';
import type { HostCan, HostState, Up } from '@clawket/inbox';
import { divisionOf, ReservedRegions } from '../components/ui/ReservedRegions';
import { LaunchLoading } from '../app/launch-loading';
import { useAppServices } from '../app/services-context';
import { canOpenFromClient } from '../web/navigation-policy';
import { PhoneBridge } from './bridge';
import { useUpgrade } from '../link/use-upgrade';
import { importShare } from './media';
import { useLinks } from '../link/use-links';
import { Drafts } from './drafts';
import { useEnvironment } from './environment';
import { InterfaceChoice } from './interface-context';
import { useNativeActions } from './native-actions';
import { PageStore } from './kept';
import { pageStore } from './page-disk';
import { IncomingShareStore } from '../services/incoming-share';
import { answerFavorites } from './favorites';
import { openPage, pages } from './pages';
import { HELLO_LIMIT_MS, Recovery, type PageInfo } from './recovery';
import { useSourceHost } from './source-host';
import { useNotices } from './notices';
import { useVoiceActions } from './voice';
import { selectedReply } from './poster';
import { answer, haptic } from './system-actions';

type Props = { page: PageInfo; fallback: () => void };
type Failure = 'silent' | 'died';
const android = Platform.OS === 'android';
const Surface = android ? requireNativeViewManager<ViewProps>('ClawketClient') : View;
const newRun = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('');
const capabilities: HostCan = {
  voice: false, camera: false, library: false, files: false, folder: false, paste: false, scan: false,
  save: false, preview: false, poster: false, favorites: false, badge: false, notify: 'no',
  share: true, classic: true, haptics: true, pages,
};

function sentShareId(message: { t: string; id?: unknown }): string | undefined {
  return message.t === 'share/sent' && typeof message.id === 'string' ? message.id : undefined;
}

// Give the WebView a native commit before loading the other screens. They can initialize while WebKit starts.
function NativePages() {
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setMounted(true));
    return () => cancelAnimationFrame(frame);
  }, []);
  if (!mounted) return null;
  const { PhoneNavigator } = require('../app/ClassicApp') as typeof import('../app/ClassicApp');
  return <PhoneNavigator overClient />;
}

export function NewApp({ page, fallback }: Props) {
  const [recovery] = useState(() => new Recovery());
  const [attempt, setAttempt] = useState(0);
  const [division, setDivision] = useState<HostState['insets']['division']>();
  const environment = useEnvironment(division);
  const [demoRequested, setDemoRequested] = useState(() => isClientDemoEnabled(__DEV__, applicationId));
  const { connections, openings } = useAppServices();
  const demo = demoRequested && !openings?.pending && connections.connections.length === 0;
  const leaveDemo = useCallback(() => setDemoRequested(false), []);
  useEffect(() => {
    if (!demo && demoRequested) leaveDemo();
  }, [demo, demoRequested, leaveDemo]);
  const view = useRef<WebView>(null);
  const bridge = useMemo(() => new PhoneBridge(page.uri, android, newRun(), js => view.current?.injectJavaScript(js)), [page.uri, attempt, demo]);
  // Keep connection coordination alive across process deaths. Only its per-page subscriptions reset.
  const sources = useSourceHost(bridge.send, environment.values.online);
  const native = useNativeActions(bridge.send, sources.access);
  const voice = useVoiceActions(bridge.send, !demo);
  const failed = useCallback((cause: Failure) => {
    if (recovery.retry(Date.now(), cause)) setAttempt(n => n + 1);
    else fallback();
  }, [fallback, recovery]);
  return (
    <View style={styles.root}>
      <ClientPage key={String(attempt) + String(demo)} demo={demo} leaveDemo={leaveDemo} page={page} failed={failed} view={view} bridge={bridge}
        sources={sources} native={native} voice={voice} environment={environment} />
      <ReservedRegions onRegionsChange={event => setDivision(divisionOf(event.nativeEvent))} />
      <NativePages />
    </View>
  );
}

function ClientPage({ page, failed, view, bridge, sources, native, voice, environment, demo, leaveDemo }: {
  demo: boolean;
  leaveDemo: () => void;
  page: PageInfo;
  failed: (cause: Failure) => void;
  view: React.RefObject<WebView | null>;
  bridge: PhoneBridge;
  sources: ReturnType<typeof useSourceHost>;
  native: ReturnType<typeof useNativeActions>;
  voice: ReturnType<typeof useVoiceActions>;
  environment: ReturnType<typeof useEnvironment>;
}) {
  const choice = useContext(InterfaceChoice);
  const services = useAppServices();
  const { connections, activeRouteName, announcementVisible, paywallVisible, classic } = services;
  const [poster, preview] = useState<Extract<Up, { t: 'poster' }>>();
  const selected = poster && selectedReply(services, poster);
  const covered = !!selected || (activeRouteName !== null && activeRouteName !== 'Roster') || paywallVisible ||
    announcementVisible || !!services.openings?.waitingForShare || classic.sessionPanelVisible || classic.archivesVisible || !!classic.exportTarget;
  const { active, values, setMode, canvas, photo } = environment;
  const ready = connections.initialized && (!connections.connections.length || sources.sources.length > 0);
  const [store] = useState(() => demo ? new PageStore({ read: () => null, write: () => {} }) : pageStore());
  const [drafts] = useState(() => new Drafts(store, bridge.send));
  const unavailable = useCallback(() => failed('silent'), [failed]);
  const paired = useLinks(bridge.send, store, unavailable);
  const { links } = paired;
  useEffect(() => { if (demo && links?.length) leaveDemo(); }, [demo, links, leaveDemo]);
  const firstRun = useRef(false);
  useEffect(() => {
    if (demo || !links || links.length || !services.navigationReady || !activeRouteName || !connections.initialized || firstRun.current) return;
    firstRun.current = true;
    if (connections.connections.length === 0 && !services.openings?.pending && activeRouteName === 'Roster') {
      services.rootNavigationRef.reset({ index: 0, routes: [{ name: 'Onboarding', params: { presentation: 'root' } }] });
    }
  }, [demo, links, services.navigationReady, services.rootNavigationRef, connections.initialized, connections.connections.length, activeRouteName]);
  const notices = useNotices(services.openings, sources.access, values.language, active, !demo, bridge.send);
  const can: HostCan = demo
    ? { ...capabilities, classic: false, share: false, pages: ['connections', 'connect'] }
    : { ...capabilities, ...native.can, ...voice.can, ...notices.can, poster: true, favorites: true, scan: true };
  const [booted, setBooted] = useState(false);
  const [painted, setPainted] = useState(false);
  useEffect(() => {
    if (!poster || selected) return;
    if (poster.ask) bridge.send({ t: 'answer', ask: poster.ask, ok: false, code: 'denied' });
    preview(undefined);
  }, [bridge, poster, selected]);
  const upgrade = useUpgrade(!demo && painted && active && ready && connections.activeState === 'ready'
    ? connections.activeConnectionId : null, values.device, bridge.send);
  const [splash, setSplash] = useState(true);
  const [back, setBack] = useState(false);
  const [modal, setModal] = useState(false);
  const [bars, setBars] = useState<'auto' | 'light' | 'dark'>('auto');
  const ended = useRef(false);
  const openings = services.openings;
  useEffect(() => {
    if (links && !demo) openings?.setLinks(links, importShare);
  }, [links, openings, demo]);
  useEffect(() => {
    openings?.page(bridge.send, active && painted && !demo && !covered && !modal && ready, !back);
  }, [openings, bridge, active, painted, demo, covered, modal, ready, back]);
  useLayoutEffect(() => () => openings?.detach(bridge.send), [openings, bridge]);
  const cleanup = useRef(() => {});
  cleanup.current = () => { drafts.stop(); sources.reset(); native.reset(); voice.reset(); notices.reset(); };

  const recover = useCallback((cause: Failure) => {
    if (ended.current) return;
    ended.current = true;
    bridge.stop();
    failed(cause);
  }, [bridge, failed]);
  useLayoutEffect(() => () => {
    ended.current = true;
    bridge.stop();
    cleanup.current();
  }, [bridge]);
  useEffect(() => {
    if (painted) return;
    const timer = setTimeout(() => setSplash(false), 1500);
    return () => clearTimeout(timer);
  }, [painted]);
  useEffect(() => {
    if (painted || !active) return;
    const timer = setTimeout(() => recover('silent'), HELLO_LIMIT_MS);
    return () => clearTimeout(timer);
  }, [painted, active, recover]);

  useEffect(() => {
    if (!android || covered || !back) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      bridge.send({ t: 'back' });
      return true;
    });
    return () => sub.remove();
  }, [bridge, covered, back]);
  useEffect(() => {
    const sub = AppState.addEventListener('memoryWarning', () => bridge.send({ t: 'trim' }));
    return () => sub.remove();
  }, [bridge]);
  useEffect(() => { if (booted) bridge.send({ t: 'cover', on: covered }); }, [bridge, booted, covered]);
  useEffect(() => { if (booted) bridge.send({ t: 'active', on: active }); }, [bridge, booted, active]);
  useEffect(() => { if (!demo) bridge.send({ t: 'net', online: values.online }); }, [bridge, values.online]);
  useEffect(() => { bridge.send({ t: 'insets', insets: values.insets }); }, [bridge, values.insets]);
  useEffect(() => { bridge.send({ t: 'look', look: values.look }); }, [bridge, values.look]);
  useEffect(() => {
    bridge.send({ t: 'language', language: values.language, rtl: values.rtl });
  }, [bridge, values.language, values.rtl]);
  const sourceList = JSON.stringify(sources.sources);
  const access = JSON.stringify(sources.access);
  const canList = JSON.stringify(can);
  useEffect(() => {
    if (ready && !demo) bridge.send({ t: 'sources', sources: sources.sources });
  }, [bridge, ready, sourceList]);
  useEffect(() => {
    if (ready && !demo) bridge.send({ t: 'access', access: sources.access });
  }, [bridge, ready, access]);
  useEffect(() => { bridge.send({ t: 'can', can }); }, [bridge, canList]);
  const showDrafts = !demo && booted && !covered && connections.initialized && !services.permissionsLoading;
  useEffect(() => () => drafts.stop(), [drafts, showDrafts]);
  useEffect(() => {
    if (showDrafts) void drafts.restore(services).catch(() => undefined);
  }, [drafts, showDrafts, connections.roster, sourceList, access]);

  function boot(): HostState | undefined {
    if (!links || (demo && links.length)) return;
    if (demo) {
      // Only a deliberately isolated empty-registry build waits for the registry.
      if (!connections.initialized) return;
      setBooted(true);
      return { ...values, links: [], can, access: { full: true, canAdd: true, rules: [] },
        online: true, prefs: { demo: '1' }, sources: [] };
    }
    try {
      const saved = store.boot();
      setBooted(true);
      return {
        ...values, ...saved, links, can, access: sources.access,
        // No empty sources event before the registry is ready. The page prunes pending echoes on removal.
        sources: ready ? sources.sources : store.sources().filter(id => !id.startsWith('l')).map(id => ({ id, kind: 'connection' })),
      };
    } catch {
      recover('silent');
      return;
    }
  }

  function receive(m: Up) {
    if (demo) {
      if (m.t === 'page' && m.page.name === 'connect') return leaveDemo();
      if (m.t !== 'painted' && m.t !== 'nav' && m.t !== 'bars' && m.t !== 'haptic') {
        if (m.ask && m.t !== 'drop') bridge.send({ t: 'answer', ask: m.ask, ok: false, code: 'unsupported' });
        return;
      }
    }
    if (m.t === 'share/done') return void openings?.done(m.id);
    const completed = sentShareId(m);
    if (completed) {
      if (openings?.sent(completed)) void IncomingShareStore.remove(completed).catch(() => undefined);
      return;
    }
    if (upgrade(m) || paired.receive(m) || sources.receive(m) || native.receive(m) || voice.receive(m) || notices.receive(m)) return;
    switch (m.t) {
      case 'opened': return openings?.opened(bridge.send);
      case 'painted': return setPainted(true);
      case 'nav':
        setModal(m.modal);
        return setBack(m.modal || m.depth > 0);
      case 'bars': return setBars(m.style);
      case 'theme': return setMode(m.mode);
      case 'open':
        if (canOpenFromClient(m.url)) services.openExternalUrl(m.url);
        return;
      case 'poster':
        if (!m.ask) return;
        if (covered || !selectedReply(services, m)) return bridge.send({ t: 'answer', ask: m.ask, ok: false, code: 'denied' });
        preview(m);
        return;
      case 'drop':
        if (poster?.ask === m.ask) preview(undefined);
        return;
      case 'favorite': case 'favorites': return void answerFavorites(services, m, bridge.send);
      case 'page': return openPage(services, m.page);
      case 'classic': return choice?.choose('classic');
      case 'haptic': return void haptic(m.kind).catch(() => undefined);
      case 'keep/list': case 'keep/conv': case 'keep/ui': case 'keep/outbox': case 'keep/pref':
        return store.keep(m);
      case 'keep/draft': return drafts.write(services, m.key, m.draft);
      case 'kept':
        if (m.ask !== undefined) bridge.send({ t: 'answer', ask: m.ask, ok: true, r: store.conversation(m.key) });
        return;
      default: return void answer(m, bridge.send, photo);
    }
  }

  const Poster = selected ? (require('../components/chat/ChatSharePosterModal') as typeof import('../components/chat/ChatSharePosterModal')).ChatSharePosterModal : null;
  const source = useMemo(() => ({ uri: page.uri }), [page.uri]);
  return (
    <View style={[StyleSheet.absoluteFill, { backgroundColor: canvas }]} accessibilityElementsHidden={covered}
      importantForAccessibility={covered ? 'no-hide-descendants' : 'auto'} pointerEvents={covered ? 'none' : 'auto'}>
      {!covered && bars !== 'auto' ? <StatusBar style={bars} /> : null}
      <Surface style={styles.root} collapsable={false}>
        <WebView
          ref={view}
          source={source}
          style={{ backgroundColor: canvas }}
          // RN WebView opens URLs outside its whitelist itself. Decide every request here instead.
          originWhitelist={['*']}
          onShouldStartLoadWithRequest={request => request.url === page.uri}
          onLoadStart={({ nativeEvent }) => {
            if (!bridge.load(nativeEvent.url)) return recover('died');
            if (android) (require('./android-start') as typeof import('./android-start')).show();
          }}
          onMessage={({ nativeEvent }) => bridge.receive(nativeEvent.url, nativeEvent.data, boot, receive)}
          onOpenWindow={() => {}}
          onError={() => recover('died')}
          onRenderProcessGone={() => recover('died')}
          onContentProcessDidTerminate={() => recover('died')}
          allowingReadAccessToURL={page.root}
          allowFileAccess={false}
          allowFileAccessFromFileURLs={false}
          allowUniversalAccessFromFileURLs={false}
          setSupportMultipleWindows={false}
          javaScriptCanOpenWindowsAutomatically={false}
          mixedContentMode="never"
          webviewDebuggingEnabled={__DEV__}
          sharedCookiesEnabled={false}
          thirdPartyCookiesEnabled={false}
          domStorageEnabled={false}
          geolocationEnabled={false}
          allowsLinkPreview={false}
          textZoom={100}
          decelerationRate={0.998}
          // The page already shortens for the keyboard. A second WKWebView pan can move
          // the entire document offscreen on a display change. Inner scrollers stay native.
          scrollEnabled={Platform.OS !== 'ios'}
          bounces={false}
          automaticallyAdjustContentInsets={false}
          contentInsetAdjustmentBehavior="never"
          keyboardDisplayRequiresUserAction
        />
      </Surface>
      {Poster && selected && <Poster visible {...selected} onClose={() => {
        preview(undefined);
        if (poster?.ask) bridge.send({ t: 'answer', ask: poster.ask, ok: true, r: { done: true } });
      }} />}
      {splash && !painted ? <View style={StyleSheet.absoluteFill} pointerEvents="none"><LaunchLoading /></View> : null}
    </View>
  );
}

const styles = StyleSheet.create({ root: { flex: 1 } });
