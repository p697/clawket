import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AppState, BackHandler, Platform, StyleSheet, View, type ViewProps } from 'react-native';
import { requireNativeViewManager } from 'expo-modules-core';
import { StatusBar } from 'expo-status-bar';
import { WebView } from 'react-native-webview';
import type { HostCan, HostState, Up } from '@clawket/inbox';
import { LaunchLoading } from '../app/launch-loading';
import { hasAssistants } from '../inbox-source/ids';
import { useAppServices } from '../app/services-context';
import { Companion } from '../components/ui/Companion';
import { Motion } from '../theme/tokens';
import { canOpenFromClient } from '../web/navigation-policy';
import type { PhoneBridge } from './bridge';
import { useUpgrade } from '../link/use-upgrade';
import { useLinks, type SavedLinks } from '../link/use-links';
import { Drafts } from './drafts';
import type { useEnvironment } from './environment';
import type { useNativeActions } from './native-actions';
import type { PageStore } from './kept';
import { IncomingShareStore } from '../services/incoming-share';
import { answerFavorites } from './favorites';
import { openPage, pages } from './pages';
import { HELLO_LIMIT_MS, type PageInfo } from './recovery';
import type { useSourceHost } from './source-host';
import type { useNotices } from './notices';
import type { useVoiceActions } from './voice';
import { selectedReply } from './poster';
import { answer, haptic } from './system-actions';

export type Failure = 'silent' | 'died';
const android = Platform.OS === 'android';
const Surface = android ? requireNativeViewManager<ViewProps>('ClawketClient') : View;
const capabilities: HostCan = {
  voice: false, camera: false, library: false, files: false, folder: false, paste: false, scan: false,
  save: false, preview: false, poster: false, favorites: false, badge: false, notify: 'no',
  share: true, haptics: true, pages,
};

function sentShareId(message: { t: string; id?: unknown }): string | undefined {
  return message.t === 'share/sent' && typeof message.id === 'string' ? message.id : undefined;
}

/** The bundled page, for as long as one process draws it. The home of the shell can lie above it. */
export function ClientPage({ page, failed, view, bridge, sources, native, voice, notices, environment, demo, leaveDemo, store, saved, front, nested, shows, onBack, onLeave, onListed }: {
  demo: boolean;
  store: PageStore;
  saved: SavedLinks;
  notices: ReturnType<typeof useNotices>;
  /** Nothing of the shell's own lies above it. */
  front: boolean;
  /** Set when the shell has a home of its own, with what that home shows itself. */
  nested?: readonly string[];
  /** It is all there is to see while the app starts. */
  shows: boolean;
  /** Whether it has something of its own to go back to. */
  onBack: (back: boolean) => void;
  /** Back to that home. */
  onLeave: () => void;
  onListed: () => void;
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
  const services = useAppServices();
  const { connections, announcementVisible, paywallVisible, classic } = services;
  const [poster, preview] = useState<Extract<Up, { t: 'poster' }>>();
  const selected = poster && selectedReply(services, poster);
  const covered = !!selected || !front || paywallVisible ||
    announcementVisible || !!services.openings?.waitingForShare || classic.sessionPanelVisible || classic.archivesVisible || !!classic.exportTarget;
  const { active, values, setMode, canvas, photo } = environment;
  const ready = connections.initialized
    && (sources.sources.length > 0 || connections.connections.every(({ backendKind }) => hasAssistants(backendKind)));
  const [drafts] = useState(() => new Drafts(store, bridge.send));
  const paired = useLinks(bridge.send, store, saved);
  const { links } = saved;
  useEffect(() => { if (saved.failed && !links) failed('silent'); }, [saved.failed, links, failed]);
  const can: HostCan = demo
    ? { ...capabilities, share: false, pages: ['connections', 'connect'] }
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
  const [splash, setSplash] = useState(shows);
  // Opened before it had anything to show. A wait that is over at once shows nothing.
  const isWaiting = !!nested && front && !painted;
  const [waits, setWaits] = useState(false);
  useEffect(() => {
    if (!isWaiting) return setWaits(false);
    const timer = setTimeout(() => setWaits(true), Motion.loadingGrace);
    return () => clearTimeout(timer);
  }, [isWaiting]);
  const [back, setBack] = useState(false);
  const [modal, setModal] = useState(false);
  const [bars, setBars] = useState<'auto' | 'light' | 'dark'>('auto');
  const ended = useRef(false);
  const openings = services.openings;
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
    if (!android || covered || (!back && !nested)) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (back) bridge.send({ t: 'back' });
      else onLeave();
      return true;
    });
    return () => sub.remove();
  }, [bridge, covered, back, !nested, onLeave]);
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
  const above = JSON.stringify(nested);
  useEffect(() => {
    if (booted && !demo) bridge.send({ t: 'nested', on: !!nested, native: [...nested ?? []] });
  }, [bridge, booted, demo, above]);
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
      const kept = store.boot();
      const opening = !covered ? openings?.claim(bridge.send) : undefined;
      setBooted(true);
      return {
        ...values, ...kept, ...(opening && { open: opening }), links, ...(nested && { nested: true, native: [...nested] }), can, access: sources.access,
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
    if (upgrade(m) || paired(m) || sources.receive(m) || native.receive(m) || voice.receive(m) || notices.receive(m)) return;
    switch (m.t) {
      case 'opened': return openings?.opened(bridge.send);
      case 'painted': return setPainted(true);
      case 'nav':
        setModal(m.modal);
        onBack(m.modal || m.depth > 0);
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
      case 'leave': return onLeave();
      case 'haptic': return void haptic(m.kind).catch(() => undefined);
      case 'keep/list': case 'keep/conv': case 'keep/ui': case 'keep/outbox': case 'keep/pref':
        store.keep(m);
        if (m.t === 'keep/list') onListed();
        return;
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
      {waits ? <View testID="page-waiting" style={[StyleSheet.absoluteFill, styles.waiting]} pointerEvents="none"><Companion pose="curious" /></View> : null}
      {splash && !painted ? <View style={StyleSheet.absoluteFill} pointerEvents="none"><LaunchLoading /></View> : null}
    </View>
  );
}

const styles = StyleSheet.create({ root: { flex: 1 }, waiting: { alignItems: 'center', justifyContent: 'center' } });
