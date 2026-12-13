import { deviceOrigin, webOrigin } from '../../mobile/src/web-access/origins';

type Entry = 'browser' | 'device' | 'combined';

// The local server and an explicitly configured isolated preview can exercise
// both roles together. Never treat an unrecognized production host as a preview.
export function entryFor(url: URL, preview: string): Entry | undefined {
  if (url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1')) {
    return 'combined';
  }
  if (url.protocol !== 'https:') return;
  if (url.origin === webOrigin) return 'browser';
  if (url.origin === deviceOrigin) return 'device';
  if (preview && url.origin === preview) return 'combined';
}

export function acceptsSocket(entry: Entry, browser: boolean, origin: string | null, expected: string) {
  if (entry !== 'combined' && browser !== (entry === 'browser')) return false;
  // Web pages must present their exact origin. Native clients may omit it.
  return origin === expected || (!browser && origin === null);
}
