import { useCallback, useEffect, useState } from 'react';
import { AppState, Linking } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import { requireOptionalNativeModule } from 'expo';

/** The preference the notification host reads (`client/notices.ts`). */
const PREFERENCE = 'clawket.notifications.v1';

export type PhoneNotices = 'checking' | 'unavailable' | 'on' | 'off';

/** Whether this phone shows Clawket's notifications, and the one way to turn them on. */
export function usePhoneNotices(): Readonly<{ state: PhoneNotices; turnOn: () => Promise<void> }> {
  const [state, setState] = useState<PhoneNotices>('checking');
  const read = useCallback(async () => {
    if (!requireOptionalNativeModule<{ available?: boolean }>('ClawketPush')?.available) return setState('unavailable');
    const [wanted, permission] = await Promise.all([AsyncStorage.getItem(PREFERENCE), Notifications.getPermissionsAsync()]);
    setState(wanted === '1' && permission.granted ? 'on' : 'off');
  }, []);
  useEffect(() => {
    const refresh = () => { void read().catch(() => setState('unavailable')); };
    refresh();
    // Permission changes in the system settings, so read it again on return.
    const subscription = AppState.addEventListener('change', next => { if (next === 'active') refresh(); });
    return () => subscription.remove();
  }, [read]);
  const turnOn = useCallback(async () => {
    const permission = await Notifications.requestPermissionsAsync();
    if (permission.granted) await AsyncStorage.setItem(PREFERENCE, '1');
    else if (!permission.canAskAgain) await Linking.openSettings();
    await read();
  }, [read]);
  return { state, turnOn };
}
