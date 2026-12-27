import type { UiHost } from '@clawket/inbox';
import { version } from '../../package.json';
import { phoneHost, type PhoneWindow } from './phone';
import { webHost } from './web';

/** The page is loaded from the installed bundle on a phone, never from the hosted web site. */
interface DesktopPort {
  postMessage(text: string): void;
  listen(hear: (text: string) => void): void;
}

export async function connectHost(): Promise<UiHost> {
  const page: Window & PhoneWindow & { clawketHost?: UiHost | DesktopPort } = window;
  if (location.protocol === 'file:' && page.ReactNativeWebView) return phoneHost(page, version);
  if (location.protocol === 'clawket-app:' && page.clawketHost) {
    const port = page.clawketHost;
    if ('kind' in port) return port;
    // contextBridge freezes exposed values. Keep the changing UiHost on this side of the isolated preload.
    const desktop: PhoneWindow = { ReactNativeWebView: { postMessage: text => port.postMessage(text) } };
    port.listen(text => {
      const size = 80 * 1024;
      if (text.length <= size) return desktop.__clawket?.(text);
      const total = Math.ceil(text.length / size);
      for (let i = 0; i < total; i++) desktop.__clawketPart?.('desktop', i, total, text.slice(i * size, (i + 1) * size));
    });
    return phoneHost(desktop, version, 'desktop');
  }
  return webHost();
}
