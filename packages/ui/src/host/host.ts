import type { UiHost } from '@clawket/inbox';
import { webHost } from './web';

/** The shell around the page. On a phone it answers only once it has read what it keeps. */
export const connectHost = async (): Promise<UiHost> => webHost();
