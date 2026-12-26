import React from 'react';
import { Platform, StyleSheet, type NativeSyntheticEvent, type ViewProps } from 'react-native';
import type { Division } from '@clawket/inbox';

export type RegionsSnapshot = {
  width: number;
  height: number;
  regions: { x: number; y: number; width: number; height: number }[];
};
type Props = ViewProps & { onRegionsChange: (event: NativeSyntheticEvent<RegionsSnapshot>) => void };

function observer() {
  if (Platform.OS !== 'ios' || Platform.isMacCatalyst || !(parseFloat(String(Platform.Version)) >= 27.1)) return null;
  const { requireNativeViewManager, requireOptionalNativeModule } = require('expo-modules-core') as typeof import('expo-modules-core');
  return requireOptionalNativeModule('ClawketReservedRegions') ? requireNativeViewManager<Props>('ClawketReservedRegions') : null;
}
const NativeObserver = observer();
export const hasReservedRegions = NativeObserver !== null;

export function ReservedRegions(props: Props): React.JSX.Element | null {
  return NativeObserver ? <NativeObserver {...props} style={StyleSheet.absoluteFill}
    pointerEvents="none" accessible={false} accessibilityElementsHidden /> : null;
}

/** The existing bridge also reports camera occlusions. Only an interior, full-span band divides a view. */
export function divisionOf({ width, height, regions }: RegionsSnapshot): Division | undefined {
  for (const r of regions) {
    if (r.width > 0 && r.x > 0 && r.x + r.width < width && r.y < 1 && r.y + r.height > height - 1) {
      return { width, height, axis: 'x', start: r.x, end: r.x + r.width };
    }
    if (r.height > 0 && r.y > 0 && r.y + r.height < height && r.x < 1 && r.x + r.width > width - 1) {
      return { width, height, axis: 'y', start: r.y, end: r.y + r.height };
    }
  }
}
