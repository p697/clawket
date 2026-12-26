import React from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Path, Rect } from 'react-native-svg';
import geometry from '../brand/companion.json';
import { StatusBar } from 'expo-status-bar';
import { buildTheme, builtInAccents, defaultAccentId } from '../theme';

const LOADING_THEME = buildTheme('light', 'light', builtInAccents[defaultAccentId]);

// The native splash draws splash-icon.png 200 points wide (app.json, expo-splash-screen `imageWidth`),
// and the Companion fills 94 × 3.2 of its 1024-pixel canvas (scripts/generate-companion-icons.cjs).
const SPLASH_IMAGE_WIDTH = 200;
export const SPLASH_COMPANION_WIDTH = (geometry.width * 3.2 / 1024) * SPLASH_IMAGE_WIDTH;

/** Continues the native splash with the same artwork, size and centring instead of a spinner. */
export function LaunchLoading(): React.JSX.Element {
  return (
    <View style={[loadingStyles.loading, { backgroundColor: LOADING_THEME.colors.canvas }]}>
      {/* The raster would need decoding after the system splash has already disappeared. */}
      <Svg
        width={SPLASH_COMPANION_WIDTH}
        height={SPLASH_COMPANION_WIDTH * geometry.height / geometry.width}
        viewBox={`0 0 ${geometry.width} ${geometry.height}`}
        accessible={false}
      >
        {geometry.parts.map(part => <Path key={part.role} d={part.d} transform={part.transform} fill={LOADING_THEME.colors.ink} />)}
        {geometry.eyes.map(eye => <Rect key={eye.x} {...eye} fill={LOADING_THEME.colors.canvas} />)}
      </Svg>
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
});
