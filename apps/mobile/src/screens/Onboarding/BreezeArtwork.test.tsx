import React from 'react';
import { act, render } from '@testing-library/react-native';
import { BREEZE_MOTION_SCRIPT } from '../../brand/breezeMotionScript.generated';
import { BreezeArtwork, buildBreezeDrift, buildBreezePage, isBreezePageRequest, type BreezeArtworkHandle } from './BreezeArtwork';

let mockReducedMotion = false;
let mockAppStateListener: ((state: string) => void) | undefined;

jest.mock('react-native', () => {
  const ReactRuntime = require('react');
  const host = (name: string) => ({ children, ...props }: { children?: React.ReactNode }) => (
    ReactRuntime.createElement(name, props, children)
  );
  return {
    AppState: {
      currentState: 'active',
      addEventListener: (_event: string, listener: (state: string) => void) => {
        mockAppStateListener = listener;
        return { remove: () => undefined };
      },
    },
    Platform: { OS: 'ios', select: (options: Record<string, unknown>) => options.ios ?? options.default },
    Image: host('Image'),
    View: host('View'),
    StyleSheet: { absoluteFill: { position: 'absolute' }, create: <T,>(styles: T) => styles },
  };
});
const mockDownload = jest.fn(async () => undefined);
const mockInject = jest.fn();
const mockRead = jest.fn(async (_uri: string) => 'UEFJTlQ=');

jest.mock('react-native-reanimated', () => {
  const ReactRuntime = require('react');
  return {
    __esModule: true,
    default: { View: ({ children, ...props }: { children?: React.ReactNode }) => ReactRuntime.createElement('AnimatedView', props, children) },
    useReducedMotion: () => mockReducedMotion,
    useSharedValue: (value: number) => ({ value }),
    useAnimatedStyle: (style: () => object) => style(),
    withTiming: (value: number) => value,
  };
});

jest.mock('react-native-webview', () => {
  const ReactRuntime = require('react');
  class WebView extends ReactRuntime.Component {
    injectJavaScript(script: string) { mockInject(script); }
    render() { return ReactRuntime.createElement('WebView', this.props); }
  }
  return { __esModule: true, default: WebView };
});

jest.mock('expo-asset', () => ({
  Asset: { fromModule: (source: number) => ({ localUri: `file:///cache/${source}.jpg`, downloadAsync: mockDownload }) },
}));

jest.mock('expo-file-system', () => ({
  File: class {
    constructor(private readonly uri: string) {}
    base64() { return mockRead(this.uri); }
  },
}));

async function settle() {
  await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
}

describe('BreezeArtwork', () => {
  beforeEach(() => {
    mockReducedMotion = false;
    mockRead.mockClear();
  });

  it('paints the static picture first and layers the living painting from the same local image', async () => {
    const view = render(<BreezeArtwork dusk={false} />);
    expect(view.getByTestId('welcome-breeze').props).toMatchObject({ source: 311, resizeMode: 'cover' });
    expect(view.queryByTestId('welcome-breeze-motion')).toBeNull();
    await settle();
    const web = view.getByTestId('welcome-breeze-motion');
    expect(web.props.source.html).toContain('src="data:image/jpeg;base64,UEFJTlQ="');
    expect(web.props.source.html).toContain(BREEZE_MOTION_SCRIPT);
    expect(web.props.scrollEnabled).toBe(false);
    expect(web.props.setSupportMultipleWindows).toBe(false);
  });

  it('follows the appearance with the dusk painting', async () => {
    const view = render(<BreezeArtwork dusk />);
    expect(view.getByTestId('welcome-breeze').props.source).toBe(312);
    await settle();
    expect(mockRead).toHaveBeenCalledWith('file:///cache/312.jpg');
    expect(view.getByTestId('welcome-breeze-motion')).toBeTruthy();
  });

  it('keeps only the static picture under reduced motion', async () => {
    mockReducedMotion = true;
    const view = render(<BreezeArtwork dusk={false} />);
    await settle();
    expect(view.getByTestId('welcome-breeze')).toBeTruthy();
    expect(view.queryByTestId('welcome-breeze-motion')).toBeNull();
    expect(mockRead).not.toHaveBeenCalled();
  });

  it('retires the painting in the background and brings it back on return', async () => {
    const view = render(<BreezeArtwork dusk={false} />);
    await settle();
    act(() => mockAppStateListener?.('background'));
    expect(view.queryByTestId('welcome-breeze-motion')).toBeNull();
    act(() => mockAppStateListener?.('active'));
    expect(view.getByTestId('welcome-breeze-motion')).toBeTruthy();
  });

  it('hands scroll velocity to the painting only once it is drawing', async () => {
    mockInject.mockClear();
    const artwork = React.createRef<BreezeArtworkHandle>();
    const view = render(<BreezeArtwork ref={artwork} dusk={false} />);
    await settle();
    artwork.current?.drift(900);
    expect(mockInject).not.toHaveBeenCalled();
    act(() => view.getByTestId('welcome-breeze-motion').props.onMessage({ nativeEvent: { data: 'breeze-ready' } }));
    artwork.current?.drift(-412.6);
    artwork.current?.drift(Number.NaN);
    expect(mockInject.mock.calls).toEqual([['window.breeze&&window.breeze.drift(-413);true;']]);
    expect(buildBreezeDrift(Infinity)).toBeNull();
    // A painting retired in the background takes no calls until it draws again.
    act(() => mockAppStateListener?.('background'));
    act(() => mockAppStateListener?.('active'));
    artwork.current?.drift(300);
    expect(mockInject).toHaveBeenCalledTimes(1);
  });

  it('only lets its own page load', () => {
    expect(isBreezePageRequest({ url: 'about:blank' })).toBe(true);
    expect(isBreezePageRequest({ url: 'data:text/html,x' })).toBe(true);
    for (const url of ['https://clawket.ai', 'http://127.0.0.1', 'file:///etc/hosts', 'javascript:alert(1)']) {
      expect(isBreezePageRequest({ url })).toBe(false);
    }
  });

  it('builds a page that mounts the shared script and reports its first frame', () => {
    const page = buildBreezePage('data:image/jpeg;base64,AA==');
    expect(page.startsWith('<!doctype html>')).toBe(true);
    expect(page).toContain('window.breeze=ClawketBreeze.mountBreezeMotion(host,host.querySelector("img")');
    expect(page).toContain('touchAction:"none"');
    expect(page).toContain('window.ReactNativeWebView.postMessage("breeze-ready")');
    expect(page).not.toMatch(/https?:\/\//);
  });
});
