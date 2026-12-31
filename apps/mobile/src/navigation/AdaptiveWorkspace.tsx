import React, { useEffect, useMemo, useState } from 'react';
import { I18nManager, Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { dividedSpace, type Division } from '@clawket/inbox';
import { divisionOf, ReservedRegions } from '../components/ui/ReservedRegions';
import { Space } from '../theme/tokens';
import { useTranslation } from 'react-i18next';
import { useAppTheme } from '../theme';
import { getRuntimePlatform } from '../utils/platform';
import { resolveWorkspaceLayout } from '../utils/ipad-layout';

import { WorkspaceContext } from './workspace-context';

/** The navigator stays in the same slot across resize, rotation and sidebar changes. */
export function AdaptiveWorkspace({ routeName, selectionKey, roster, isClear = false, children }: {
  routeName: string;
  selectionKey?: string;
  roster: React.ReactNode;
  /** Lets the 4.0 page below through. The panes draw their own ground. */
  isClear?: boolean;
  children: (wideRoster: boolean) => React.ReactNode;
}): React.JSX.Element {
  const { width, height, fontScale } = useWindowDimensions();
  const { theme } = useAppTheme();
  const insets = useSafeAreaInsets();
  const usableWidth = Math.max(0, width - insets.left - insets.right);
  const enabled = getRuntimePlatform() === 'ios';
  const [division, setDivision] = useState<Division>();
  const split = enabled && division ? dividedSpace(width, height, insets, division, I18nManager.isRTL) : undefined;
  const { t } = useTranslation('common');
  const [collapsed, setCollapsed] = useState(false);
  const layout = resolveWorkspaceLayout({ width: usableWidth, fontScale, enabled });
  const eligible = roster != null && !['Onboarding', 'OpenClawDirect', 'Paywall'].includes(routeName);
  const wideRoster = layout.wide && eligible && (routeName === 'Roster' || !collapsed);
  // Keep an unsplit navigator on a single page of the book. The transparent
  // roster placeholder above the client must leave the whole client visible.
  const single = !wideRoster && split?.columns ? split.panel : insets;
  const horizontalInsets = enabled ? {
    paddingStart: I18nManager.isRTL ? single.right : single.left,
    paddingEnd: I18nManager.isRTL ? single.left : single.right,
  } : { paddingLeft: insets.left, paddingRight: insets.right };
  const [drawer, setDrawer] = useState(false);
  const overlay = layout.canShowRoster && eligible && !layout.wide && drawer && routeName !== 'Roster';
  useEffect(() => { setDrawer(false); }, [routeName, selectionKey, layout.wide, layout.canShowRoster]);
  const columns = wideRoster ? split?.columns : undefined;
  const sidebarWidth = columns?.leading ?? layout.sidebarWidth;
  const paneWidth = columns?.trailing ?? Math.max(0, width - single.left - single.right - (wideRoster ? sidebarWidth : 0));
  const canToggle = layout.canShowRoster && eligible;
  const context = useMemo(() => ({
    constrainContent: layout.canShowRoster,
    dismissRoster: () => setDrawer(false),
    paneWidth: enabled ? paneWidth : undefined,
    toggleRoster: canToggle ? () => {
      if (layout.wide) setCollapsed(value => !value);
      else setDrawer(value => !value);
    } : undefined,
  }), [enabled, paneWidth, layout.wide, layout.canShowRoster, canToggle]);
  return (
    <WorkspaceContext.Provider value={context}>
      <View testID="workspace" style={[styles.workspace, !isClear && { backgroundColor: theme.colors.canvas }, horizontalInsets]}>
        {enabled && <ReservedRegions onRegionsChange={event => setDivision(divisionOf(event.nativeEvent))} />}
        <View testID="workspace-sidebar" style={[
          styles.sidebar,
          { width: sidebarWidth, marginEnd: columns?.gap ?? 0, display: wideRoster ? 'flex' : 'none' },
        ]} accessibilityElementsHidden={!wideRoster} importantForAccessibility={wideRoster ? 'auto' : 'no-hide-descendants'}>
          {wideRoster ? roster : null}
        </View>
        <View testID="workspace-detail" style={styles.detail}
          accessibilityElementsHidden={overlay} importantForAccessibility={overlay ? 'no-hide-descendants' : 'auto'}>
          {children(wideRoster)}
        </View>
        {overlay ? <View testID="workspace-roster-overlay" style={[StyleSheet.absoluteFill, horizontalInsets]} accessibilityViewIsModal>
          <Pressable testID="workspace-dismiss-roster" accessibilityRole="button" accessibilityLabel={t('Close')}
            onPress={() => setDrawer(false)} style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.scrim }]} />
          <View testID="workspace-roster-drawer" style={[styles.drawer, { width: Math.min(layout.sidebarWidth, paneWidth - Space.xl * 2), backgroundColor: theme.colors.canvas }]}>
            {roster}
          </View>
        </View> : null}
      </View>
    </WorkspaceContext.Provider>
  );
}

const styles = StyleSheet.create({
  workspace: { flex: 1, flexDirection: 'row' },
  sidebar: { flexShrink: 0 },
  detail: { flex: 1, minWidth: 0 },
  drawer: { height: '100%' },
});
