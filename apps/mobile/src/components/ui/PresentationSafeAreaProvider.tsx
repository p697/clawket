import React, { useLayoutEffect, useState } from 'react';
import {
  SafeAreaFrameContext,
  SafeAreaInsetsContext,
  SafeAreaProvider,
  useSafeAreaFrame,
  useSafeAreaInsets,
  type Metrics,
  type SafeAreaProviderProps,
} from 'react-native-safe-area-context';
import { dividedSpace, type Division } from '@clawket/inbox';
import { divisionOf, ReservedRegions } from './ReservedRegions';

export type PresentationMetrics = Metrics & { division?: Division };
type Options = {
  onMetrics?: (metrics: PresentationMetrics) => void;
  singleRegion?: boolean;
  anchorX?: number;
};

/** Measure inside the native presentation; never seed it with the underlying pane. */
export function PresentationSafeAreaProvider({ children, onMetrics, singleRegion, anchorX, ...props }: Pick<SafeAreaProviderProps,
  'children' | 'style' | 'pointerEvents' | 'testID'
> & Options): React.JSX.Element {
  return (
    <SafeAreaFrameContext.Provider value={null}>
      <SafeAreaInsetsContext.Provider value={null}>
        <SafeAreaProvider {...props}>
          {onMetrics || singleRegion
            ? <MeasuredContent onMetrics={onMetrics} singleRegion={singleRegion} anchorX={anchorX}>{children}</MeasuredContent>
            : children}
        </SafeAreaProvider>
      </SafeAreaInsetsContext.Provider>
    </SafeAreaFrameContext.Provider>
  );
}

function MeasuredContent({ onMetrics, singleRegion, anchorX, children }: React.PropsWithChildren<Options>) {
  const frame = useSafeAreaFrame();
  const insets = useSafeAreaInsets();
  const [division, setDivision] = useState<Division>();
  useLayoutEffect(() => { onMetrics?.({ frame, insets, division }); }, [frame, insets, division, onMetrics]);
  // A detached sheet positions its container itself. Only inline cards need projected insets.
  const panel = !onMetrics && division ? dividedSpace(frame.width, frame.height, insets, division, false, anchorX)?.panel : undefined;
  return <>
    {singleRegion && <ReservedRegions onRegionsChange={event => setDivision(divisionOf(event.nativeEvent))} />}
    <SafeAreaInsetsContext.Provider value={panel ?? insets}>{children}</SafeAreaInsetsContext.Provider>
  </>;
}
