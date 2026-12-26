import { useEffect, useMemo, useState } from 'react';
import { AccessibilityInfo, AppState, Platform, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { KeyboardEvents } from 'react-native-keyboard-controller';
import { useNetworkState } from 'expo-network';
import { useTranslation } from 'react-i18next';
import type { HostState, Insets, Look } from '@clawket/inbox';
import { useAppContext } from '../contexts/AppContext';
import { resolveChatBubbleAppearance } from '../features/chat-appearance/resolver';
import { resolveChatWallpaperPalette } from '../theme/chat-wallpaper';
import { useAppTheme } from '../theme';
import { getRuntimeSystemName, isIPad } from '../utils/platform';
import { APP_PACKAGE_VERSION } from '../constants/app-version';
import { DEFAULT_CHAT_FONT_SIZE } from "../features/chat-appearance/defaults";

export function geometry(safe: Omit<Insets, 'keyboard'>, keyboard: number): Insets {
  return { ...safe, bottom: keyboard > 0 ? 0 : safe.bottom, keyboard: Math.max(0, keyboard) };
}

function useGeometry(division: Insets['division']) {
  const { top, left, right, bottom } = useSafeAreaInsets();
  const [height, setHeight] = useState(0);
  useEffect(() => {
    const show = KeyboardEvents.addListener('keyboardWillShow', (e) => setHeight(e.height));
    const hide = KeyboardEvents.addListener('keyboardWillHide', () => setHeight(0));
    return () => { show.remove(); hide.remove(); };
  }, []);
  return useMemo(() => geometry({ top, left, right, bottom, division }, height), [top, left, right, bottom, height, division]);
}

export function useEnvironment(division?: Insets['division']) {
  const { i18n } = useTranslation();
  const { width, height, fontScale } = useWindowDimensions();
  const { mode, resolvedScheme, accentId, setMode, theme } = useAppTheme();
  const { showAgentAvatar, showModelUsage, chatFontSize, chatAppearance } = useAppContext();
  const { isConnected } = useNetworkState(); // LAN connections can work without public internet access.
  const [active, setActive] = useState(AppState.currentState !== 'background');
  const [reduceMotion, setReduceMotion] = useState(false);
  useEffect(() => {
    let mounted = true;
    void AccessibilityInfo.isReduceMotionEnabled().then(value => { if (mounted) setReduceMotion(value); }).catch(() => undefined);
    const motion = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduceMotion);
    const state = AppState.addEventListener('change', value => setActive(value === 'active'));
    return () => { mounted = false; motion.remove(); state.remove(); };
  }, []);
  const insets = useGeometry(division);
  const look = useMemo<Look>(() => {
    const { kind, blur, dim } = chatAppearance.background;
    const custom = kind !== 'plain' || accentId !== 'mono' || chatAppearance.bubbles.style !== 'solid';
    const { gradient, doodle, doodleOpacity } = resolveChatWallpaperPalette(accentId, resolvedScheme);
    const { userBubble, assistantBubble } = resolveChatBubbleAppearance(theme, chatAppearance, accentId);
    return {
      mode, scheme: resolvedScheme, accent: accentId, textScale: Math.min(1.6, Math.max(0.85, fontScale)),
      chatFont: chatFontSize / DEFAULT_CHAT_FONT_SIZE, bubble: chatAppearance.bubbles, avatars: showAgentAvatar, usage: showModelUsage,
      ...(custom && { chat: {
        outgoing: userBubble.backgroundColor, ink: userBubble.textColor,
        incoming: assistantBubble.backgroundColor, edge: assistantBubble.borderColor, stroke: assistantBubble.borderWidth,
        gradient, doodle, doodleOpacity,
      } }),
      reduceMotion, wallpaper: { kind, blur, dim, ...(kind === 'photo' && { id: 'current' }) },
    };
  }, [theme, mode, resolvedScheme, accentId, fontScale, chatFontSize, chatAppearance, showAgentAvatar, showModelUsage, reduceMotion]);
  const values: Pick<HostState, 'kind' | 'os' | 'form' | 'device' | 'version' | 'language' | 'rtl' | 'online' | 'look' | 'insets'> = {
    kind: 'phone', os: Platform.OS === 'ios' ? 'ios' : 'android',
    form: isIPad || Math.min(width, height) >= 600 ? 'tablet' : 'phone',
    device: getRuntimeSystemName(), version: APP_PACKAGE_VERSION,
    language: i18n.language, rtl: i18n.dir() === 'rtl', online: isConnected !== false, look, insets,
  };
  return { active, values, setMode, canvas: theme.colors.canvas, photo: chatAppearance.background.kind === 'photo' ? chatAppearance.background.imagePath : undefined };
}
