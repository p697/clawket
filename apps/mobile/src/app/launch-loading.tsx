import React from 'react';
import { Image, StyleSheet, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { buildTheme, builtInAccents, defaultAccentId } from '../theme';

const LOADING_THEME = buildTheme('light', 'light', builtInAccents[defaultAccentId]);

const LAUNCH_MARK = require('../../assets/splash-icon.png');
// The native splash draws splash-icon.png 200 points wide (app.json, expo-splash-screen `imageWidth`),
// and the Companion fills 94 × 3.2 of its 1024-pixel canvas (scripts/generate-companion-icons.cjs).
const SPLASH_IMAGE_WIDTH = 200;
export const SPLASH_COMPANION_WIDTH = (94 * 3.2 / 1024) * SPLASH_IMAGE_WIDTH;

/** Continues the native splash with the same artwork, size and centring instead of a spinner. */
export function LaunchLoading(): React.JSX.Element {
  return (
    <View style={[loadingStyles.loading, { backgroundColor: LOADING_THEME.colors.canvas }]}>
      <Image source={LAUNCH_MARK} fadeDuration={0} style={loadingStyles.launchMark} resizeMode="contain" accessibilityIgnoresInvertColors />
      <StatusBar style="auto" />
    </View>
  );
}

export const loadingStyles = StyleSheet.create({
  loading: {
    alignItems: 'center',
    flex: 1,
    justifyContent: 'center',
  },
  launchMark: {
    width: SPLASH_IMAGE_WIDTH,
    height: SPLASH_IMAGE_WIDTH,
  },
});
