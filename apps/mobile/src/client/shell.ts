import type { SharedValue } from 'react-native-reanimated';

import type { HomeShell } from '../screens/Roster/home-model';
import type { Face } from './face';

/** What the native stack has to know of the 4.0 shell it lies in. */
export interface ClientShell {
  face: Face;
  /** Nothing is paired, so the first thing to see is how to pair. */
  isNew: boolean;
  home: HomeShell;
  /** The chats of the computers lie open, or are on their way. */
  open: boolean;
  /** 0: the home covers them. 1: it is out of the way. */
  /** The launch went straight to the chats. The home is not to be seen before it has moved. */
  placed: boolean;
  progress: SharedValue<number>;
  reduceMotion: boolean;
}
