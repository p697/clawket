import { useWorkspaceLayout } from '../../navigation/workspace-context';
import { Platform } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scrollInsets } from '../../components/ui/scrollInsets';
import { Space } from '../../theme/tokens';

export function useSetupInsets() {
  const raw = useSafeAreaInsets();
  const safe = useWorkspaceLayout().paneWidth === undefined ? raw : { ...raw, left: 0, right: 0 };
  const { fixed, scrollEnd } = scrollInsets(safe.bottom);
  return {
    ...safe,
    tightSpacingBelow: Platform.OS === 'android' ? 780 : 0,
    frame: {
      paddingTop: safe.top, paddingBottom: fixed,
      paddingLeft: safe.left, paddingRight: safe.right,
    },
    footer: Math.max(Space.sm, Math.max(Space.lg, safe.bottom) - fixed),
    scrollEnd,
  };
}
