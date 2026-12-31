import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import type { Access, FromHost, Up } from '@clawket/inbox';
import { noticeCenter as center } from './notice-center';
import { audience, noticeKeys, registration } from './notice-policy';
import type { OpenQueue } from './open-queue';

const noop = () => undefined;

/** What the page needs of notifications. Native code captures taps before React starts and owns all notification actions, including cold launches. */
export function useNotices(queue: OpenQueue | undefined, access: Access, language: string, active: boolean,
  enabled: boolean, send: (message: FromHost) => void) {
  const push = enabled && center.push?.available ? center.push : undefined;
  const { body } = useSyncExternalStore(center.subscribe, center.now);
  const notify = push ? center.can : 'no';
  const [taken, setTaken] = useState(false);
  const generation = useRef(0);
  /** Where Apple or Google reach this phone, as last heard. */
  const address = useRef<unknown>(undefined);
  const reset = useCallback(() => { generation.current += 1; }, []);
  const rooms = queue?.computers?.filter(link => access.loading || audience(access, link)).map(link => link.room);
  const fingerprint = JSON.stringify(rooms);
  const hasComputer = !!rooms?.length;

  useEffect(() => (push ? center.attach(send, hasComputer) : undefined), [push, send, hasComputer]);
  useEffect(() => {
    if (!push || !queue) return;
    const take = () => void push.take().then(list => list.forEach(tap => queue.notice(tap))).catch(noop).finally(() => setTaken(true));
    const sub = push.addListener('onOpening', take);
    take();
    return () => sub.remove();
  }, [push, queue]);
  useEffect(() => {
    if (!push || !active || center.isChanging) return;
    void center.inspect().catch(noop);
  }, [push, active]);
  useEffect(() => {
    if (rooms && push) void push.retain(rooms).catch(noop);
  }, [fingerprint, push]);
  useEffect(() => {
    if (!push || notify !== 'on') return;
    // iOS repeats the address each time it is asked for, which every registration does. Only another one needs a new registration.
    const subscription = Notifications.addPushTokenListener(({ data }) => {
      const known = address.current;
      address.current = data;
      if (known !== undefined && known !== data) send({ t: 'push' });
    });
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
    if (m.t === 'push/tried') {
      center.answered(m);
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
        if (!push) return reply('no');
        const state = await center.change(m.on, m.body);
        // The capability change drives registration. A token refresh has its own event.
        return state ? reply(state) : send({ t: 'answer', ask, ok: false, code: 'busy' });
      }
      const link = queue?.link(m.link);
      if (!push || !link || access.loading) return reply(null);
      if (notify === 'no' || center.isChanging) return reply(null);
      if (notify !== 'on' || !audience(access, link)) return reply({ on: false });
      const { ticket } = center;
      const platform = Platform.OS === 'ios' ? 'ios' : 'android';
      const token = await Notifications.getDevicePushTokenAsync();
      if (token.type !== platform || typeof token.data !== 'string' || !token.data) return reply(null);
      address.current = token.data;
      const permitted = await center.isPermitted();
      if (!permitted || generation.current !== epoch || center.ticket !== ticket || center.isChanging
        || queue?.link(link.id)?.room !== link.room) return reply(null);
      const pair = await push.rotate(link.room, link.relay);
      if (center.ticket !== ticket || center.isChanging) return reply(null);
      reply(registration(access, link, language, token.data, platform, push.environment, pair, body));
    };
    void run().catch(() => {
      if (generation.current === epoch) send({ t: 'answer', ask, ok: false, code: 'failed' });
    });
    return true;
  };
  return {
    can: { notify, ...(push && notify === 'on' && { notifyBody: body }), badge: !!push },
    receive, reset,
    /** It is known whether a notification has started the app. */
    taken: taken || !push || !queue,
  };
}
