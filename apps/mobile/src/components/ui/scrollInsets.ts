import { Platform } from 'react-native';
import { Space } from '../../theme/tokens';

/** Android system buttons cover the viewport even halfway through a list.
 * Keep that part of the inset outside the scroller. iOS scrolls it away. */
export function scrollInsets(bottom: number) {
  const fixed = Platform.OS === 'android' ? bottom : 0;
  return { fixed, scrollEnd: bottom - fixed + Space.xl };
}
