import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { requireOptionalNativeModule } from 'expo';
import * as Notifications from 'expo-notifications';
import type { Access, FromHost, HostCan, Up } from '@clawket/inbox';
import { noticeKeys, registration } from './notice-policy';
import type { OpenQueue } from './open-queue';

type Notify = HostCan['notify'];
type Tap = { room: string; key?: string; draft?: string };
type Push = {
  available: boolean;
  environment: 'production' | 'sandbox';
  prepare(): Promise<void>;
  rotate(room: string, relay: string): Promise<{ key: string; kid: string }>;
  retain(rooms: string[]): Promise<void>;
  clear(keys: { room: string; key: string }[]): Promise<void>;
  take(): Promise<Tap[]>;
  addListener(event: 'onOpening', callback: () => void): { remove(): void };
};

// Native code captures taps before React starts and owns all notification actions, including cold launches.
const host = requireOptionalNativeModule<Push>('ClawketPush');
const pref = 'clawket.notifications.v1';
const noop = () => undefined;

export function useNotices(queue: OpenQueue | undefined, access: Access, language: string, active: boolean,
  enabled: boolean, send: (message: FromHost) => void) {
  const push = enabled && host?.available ? host : undefined;
  const [notify, setNotify] = useState<Notify>('no');
  const generation = useRef(0);
  const changed = useRef(false);
  const reset = useCallback(() => { generation.current += 1; }, []);
  const rooms = queue?.computers?.map(link => link.room);
  const fingerprint = JSON.stringify(rooms);
  const inspect = useCallback(async (ask?: boolean): Promise<Notify> => {
    if (!push) return 'no';
    const allowed = ask ?? await AsyncStorage.getItem(pref) === '1';
    const settings = ask ? await Notifications.requestPermissionsAsync() : await Notifications.getPermissionsAsync();
    const state = !settings.granted && !settings.canAskAgain ? 'denied' : allowed && settings.granted ? 'on' : 'ask';
    if (state === 'on') await push.prepare();
    else if (ask === false || state === 'denied') await push.retain([]);
    if (ask !== undefined) await AsyncStorage.setItem(pref, state === 'on' ? '1' : '0');
    setNotify(state);
    return state;
  }, [push]);

  useEffect(() => {
    if (!push || !queue) return;
    const take = () => void push.take().then(list => list.forEach(tap => queue.notice(tap))).catch(noop);
    const sub = push.addListener('onOpening', take);
    take();
    return () => sub.remove();
  }, [push, queue]);
  useEffect(() => {
    if (!push || !active) return;
    void inspect().catch(noop);
  }, [push, active, inspect]);
  useEffect(() => {
    if (rooms && push) void push.retain(rooms).catch(noop);
  }, [fingerprint, push]);
  useEffect(() => {
    if (!push || notify !== 'on') return;
    const subscription = Notifications.addPushTokenListener(() => send({ t: 'push' }));
    return () => subscription.remove();
  }, [push, notify, send]);

  const receive = (m: Up) => {
    if (m.t === 'notices/clear') {
      if (push && queue?.computers) void push.clear(noticeKeys(queue.computers, m.keys)).catch(noop);
      return true;
    }
    if (m.t === 'badge') {
      if (push && notify === 'on') void Notifications.setBadgeCountAsync(Math.max(0, Math.floor(m.n))).catch(noop);
      return true;
    }
    if ((m.t !== 'push' && m.t !== 'push/reg') || !m.ask) return false;
    const { ask } = m;
    const epoch = generation.current;
    const reply = (r: unknown) => {
      if (generation.current === epoch) send({ t: 'answer', ask, ok: true, r });
    };
    const run = async () => {
      if (m.t === 'push') {
        if (changed.current) return send({ t: 'answer', ask, ok: false, code: 'busy' });
        changed.current = true;
        try {
          const state = await inspect(m.on);
          reply(state);
          if (generation.current === epoch) send({ t: 'push' });
        } finally { changed.current = false; }
        return;
      }
      const link = queue?.link(m.link);
      if (!push || !link || access.loading) return reply(null);
      if (notify !== 'on') return reply({ on: false });
      const platform = Platform.OS === 'ios' ? 'ios' : 'android';
      const token = await Notifications.getDevicePushTokenAsync();
      if (token.type !== platform || typeof token.data !== 'string' || !token.data) return reply(null);
      if (generation.current !== epoch || queue?.link(link.id)?.room !== link.room || await AsyncStorage.getItem(pref) !== '1') return reply(null);
      const pair = await push.rotate(link.room, link.relay);
      reply(registration(access, link, language, token.data, platform, push.environment, pair));
    };
    void run().catch(() => {
      if (generation.current === epoch) send({ t: 'answer', ask, ok: false, code: 'failed' });
    });
    return true;
  };
  return { can: { notify: push ? notify : 'no' as const, badge: !!push }, receive, reset };
}
