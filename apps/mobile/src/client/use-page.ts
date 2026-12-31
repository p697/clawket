import { useEffect, useState } from 'react';
import { Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo';
import { isClientEnabled } from '../config/public';
import { pageAvailable, type PageInfo } from './recovery';

// Hold the platform splash until the first native view, on Android 4.0 only.
const android = Platform.OS === 'android' && isClientEnabled()
  ? require('./android-start') as typeof import('./android-start')
  : undefined;
type NativeClient = { page(): PageInfo | null; warm?(): void; prepareStorage?(): Promise<void> };

/**
 * The bundled page, or null on a phone that cannot run it: an old WebView, or a build without a page. Undefined
 * until its folder is ready.
 */
export function usePage(): PageInfo | null | undefined {
  const [page, setPage] = useState<PageInfo | null>();
  useEffect(() => {
    if (!isClientEnabled()) return;
    let alive = true;
    void (async () => {
      const native = requireOptionalNativeModule<NativeClient>('ClawketClient');
      const found = native?.page() ?? null;
      const isFit = pageAvailable(found, Platform.OS, Number.parseFloat(String(Platform.Version)));
      // With assistants the native home comes first, and nothing may take time from it.
      const { pageStore } = require('./page-disk') as typeof import('./page-disk');
      if (isFit && pageStore().shell().face === 'chats') android?.warm(native);
      await native?.prepareStorage?.();
      if (alive) setPage(isFit ? found : null);
    })().catch(() => { if (alive) setPage(null); });
    return () => { alive = false; };
  }, []);
  return page;
}
