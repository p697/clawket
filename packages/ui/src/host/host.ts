import type { UiHost } from '@clawket/inbox';
import { version } from '../../package.json';
import { phoneHost, type PhoneWindow } from './phone';
import { webHost } from './web';

/** The page is loaded from the installed bundle on a phone, never from the hosted web site. */
export async function connectHost(): Promise<UiHost> {
  const page: Window & PhoneWindow & { clawketHost?: UiHost } = window;
  if (location.protocol === 'file:' && page.ReactNativeWebView) return phoneHost(page, version);
  if (location.protocol === 'clawket-app:' && page.clawketHost) return page.clawketHost;
  return webHost();
}
