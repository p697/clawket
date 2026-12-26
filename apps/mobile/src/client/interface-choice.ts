import { useCallback, useEffect, useState } from 'react';
import { Alert, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { requireOptionalNativeModule } from 'expo';
import { isClientEnabled } from '../config/public';
import i18n from '../i18n';
import { pageAvailable, type PageInfo } from './recovery';
import type { Interface } from './interface-context';

const KEY = 'clawket.interface.v1';
// Request the handoff before React reports its first content, on Android 4.0 only.
const android = Platform.OS === 'android' && isClientEnabled()
  ? require('./android-start') as typeof import('./android-start')
  : undefined;
type NativeClient = { page(): PageInfo | null; warm?(): void; prepareStorage?(): Promise<void> };
type State = { current: 'classic'; page?: PageInfo } | { current: 'new'; page: PageInfo };

export function useInterfaceChoice() {
  const [choice, setChoice] = useState<State | undefined>(() => isClientEnabled() ? undefined : { current: 'classic' });
  const fallback = useCallback(() => {
    android?.show();
    // Do not overwrite an explicit preference on a runtime failure.
    setChoice({ current: 'classic' });
    Alert.alert('Clawket', i18n.t('The new interface could not start. Using the previous version for now.', { ns: 'config' }));
  }, []);

  useEffect(() => {
    if (!isClientEnabled()) return;
    let alive = true;
    async function read() {
      const native = requireOptionalNativeModule<NativeClient>('ClawketClient');
      const page = native?.page() ?? null;
      const saved = await AsyncStorage.getItem(KEY);
      if (!pageAvailable(page, Platform.OS, Number.parseFloat(String(Platform.Version)))) {
        if (!alive) return;
        if (saved === 'classic') setChoice({ current: 'classic' });
        else fallback();
        return;
      }
      if (alive && android && saved !== 'classic') android.warm(native);
      await native?.prepareStorage?.();
      if (alive) setChoice({ page, current: saved === 'classic' ? 'classic' : 'new' });
    }
    void read().catch(() => { if (alive) fallback(); });
    return () => { alive = false; };
  }, [fallback]);

  useEffect(() => {
    if (choice?.current === 'classic') android?.show();
  }, [choice]);

  const choose = useCallback((next: Interface) => {
    if (!choice?.page || next === choice.current) return;
    setChoice({ page: choice.page, current: next });
    void AsyncStorage.setItem(KEY, next).catch(() => undefined);
  }, [choice]);
  return { choice, fallback, choose };
}
