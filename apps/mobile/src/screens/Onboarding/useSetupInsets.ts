import { Platform } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Space } from '../../theme/tokens';

/** On edge-to-edge Android a footer spacer only protects the last scroll
 * position. Stop the viewport at the system buttons, including in the middle
 * of the form. Keep iOS's scrollable bottom inset and keyboard behavior. */
export function useSetupInsets() {
  const safe = useSafeAreaInsets();
  const fixed = Platform.OS === 'android' ? safe.bottom : 0;
  return {
    ...safe,
    tightSpacingBelow: Platform.OS === 'android' ? 780 : 0,
    frame: {
      paddingTop: safe.top, paddingBottom: fixed,
      paddingLeft: safe.left, paddingRight: safe.right,
    },
    footer: Math.max(Space.sm, Math.max(Space.lg, safe.bottom) - fixed),
    scrollEnd: safe.bottom - fixed + Space.xl,
  };
}
