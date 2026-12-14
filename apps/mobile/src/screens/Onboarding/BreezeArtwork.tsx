import React from 'react';
import { AppState, Image, StyleSheet, View } from 'react-native';
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated';
import WebView from 'react-native-webview';
import type { ShouldStartLoadRequest, WebViewMessageEvent } from 'react-native-webview/lib/WebViewTypes';
import { Asset } from 'expo-asset';
import { File } from 'expo-file-system';
import { BREEZE_MOTION_SCRIPT } from '../../brand/breezeMotionScript.generated';
import { Motion } from '../../theme/tokens';

const DAY = require('../../../assets/companion/breeze.jpg');
const DUSK = require('../../../assets/companion/breeze-dusk.jpg');
const READY = 'breeze-ready';

/** The local painting as a data URI: WebGL may only sample an image from the page's own origin. */
const paintings = new Map<number, Promise<string>>();
export function loadBreezePainting(source: number): Promise<string> {
  let painting = paintings.get(source);
  if (!painting) {
    painting = (async () => {
      const asset = Asset.fromModule(source);
      await asset.downloadAsync();
      if (!asset.localUri) throw new Error('breeze painting unavailable');
      const data = await new File(asset.localUri).base64();
      return `data:image/jpeg;base64,${data}`;
    })();
    painting.catch(() => paintings.delete(source));
    paintings.set(source, painting);
  }
  return painting;
}

/** A self-contained page: the shared living-painting script over the same picture, no network. */
export function buildBreezePage(painting: string): string {
  return '<!doctype html><html><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">'
    + '<style>html,body{margin:0;height:100%;overflow:hidden;background:transparent;-webkit-user-select:none;user-select:none}'
    + 'picture,img{display:block;width:100%;height:100%}img{object-fit:cover;object-position:50% 50%}</style></head>'
    + `<body><picture id="breeze"><img src="${painting}" alt=""></picture><script>${BREEZE_MOTION_SCRIPT}\n`
    + 'var host=document.getElementById("breeze");window.breeze=ClawketBreeze.mountBreezeMotion(host,host.querySelector("img"),'
    + `{touchAction:"none",onReady:function(){window.ReactNativeWebView.postMessage("${READY}")}});`
    + '</script></body></html>';
}

/** The page call that hands the welcome scroll's velocity to the paint. Finite numbers only. */
export function buildBreezeDrift(pixelsPerSecond: number): string | null {
  if (!Number.isFinite(pixelsPerSecond)) return null;
  return `window.breeze&&window.breeze.drift(${Math.round(pixelsPerSecond)});true;`;
}

/** Only the page this component wrote may load; links and redirects never open. */
export function isBreezePageRequest(request: Pick<ShouldStartLoadRequest, 'url'>): boolean {
  return request.url === 'about:blank' || request.url.startsWith('data:');
}

function useAppActive(): boolean {
  const [active, setActive] = React.useState(AppState.currentState !== 'background');
  React.useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => setActive(state === 'active'));
    return () => subscription.remove();
  }, []);
  return active;
}

export type BreezeArtworkHandle = {
  /** Scroll velocity of the artwork in points per second, positive while it moves up. */
  drift: (pointsPerSecond: number) => void;
};

/**
 * The welcome illustration. The static picture always paints first; once the WebView has drawn its
 * first frame, the living painting fades in over it (wind in the grass, a brush under the finger,
 * a breeze now and then and paint that trails the page as it scrolls). Reduced motion, the
 * background or any failure keep the static picture.
 */
export const BreezeArtwork = React.forwardRef<BreezeArtworkHandle, { dusk: boolean }>(function BreezeArtwork({ dusk }, ref) {
  const reducedMotion = useReducedMotion();
  const active = useAppActive();
  const source = dusk ? DUSK : DAY;
  const [page, setPage] = React.useState<{ source: number; html: string } | null>(null);
  const opacity = useSharedValue(0);
  const web = React.useRef<WebView>(null);
  const ready = React.useRef(false);
  React.useImperativeHandle(ref, () => ({
    drift: (pointsPerSecond) => {
      const call = ready.current ? buildBreezeDrift(pointsPerSecond) : null;
      if (call) web.current?.injectJavaScript(call);
    },
  }), []);
  const fade = useAnimatedStyle(() => ({ opacity: opacity.value }));

  React.useEffect(() => {
    if (reducedMotion) return undefined;
    let current = true;
    loadBreezePainting(source)
      .then((painting) => { if (current) setPage({ source, html: buildBreezePage(painting) }); })
      .catch(() => undefined);
    return () => { current = false; };
  }, [reducedMotion, source]);

  const live = !reducedMotion && active && page?.source === source;
  React.useEffect(() => {
    if (!live) {
      ready.current = false;
      opacity.value = 0;
    }
  }, [live, opacity]);
  const onMessage = React.useCallback((event: WebViewMessageEvent) => {
    if (event.nativeEvent.data !== READY) return;
    ready.current = true;
    opacity.value = withTiming(1, { duration: Motion.duration.normal });
  }, [opacity]);

  return (
    <View style={styles.fill}>
      <Image testID="welcome-breeze" source={source} resizeMode="cover" style={styles.fill} fadeDuration={0} />
      {live && page ? (
        <Animated.View style={[StyleSheet.absoluteFill, fade]}>
          <WebView
            ref={web}
            key={source}
            testID="welcome-breeze-motion"
            source={{ html: page.html }}
            originWhitelist={['about:blank', 'data:*']}
            onShouldStartLoadWithRequest={isBreezePageRequest}
            onMessage={onMessage}
            style={styles.web}
            containerStyle={styles.web}
            scrollEnabled={false}
            bounces={false}
            overScrollMode="never"
            setSupportMultipleWindows={false}
            allowFileAccess={false}
            cacheEnabled={false}
            showsHorizontalScrollIndicator={false}
            showsVerticalScrollIndicator={false}
            androidLayerType="hardware"
          />
        </Animated.View>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  fill: { width: '100%', height: '100%' },
  web: { flex: 1, backgroundColor: 'transparent' },
});
