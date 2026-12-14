import { useCallback, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { Camera } from 'expo-camera';
import * as Clipboard from 'expo-clipboard';
import { getGatewayCameraPermissionAction } from '../utils/gateway-camera-permission';
import { checkDigits, parseTicket } from './channel';
import { joinRoom, type Guest } from './guest';
import {
  ask,
  maxComputers,
  parseComputer,
  reviewComputer,
  reviewVisits,
  VisitUnavailable,
  type Association,
  type Computer,
  type Review,
} from './phone';
import { computers, rememberComputer, removeComputer } from './storage';

type Target = { token: string; code: string };
type Issue = 'link' | 'permission' | 'invalid' | 'clipboard' | 'storage' | 'full' | 'uncertain';
type Page =
  | { kind: 'loading' }
  | { kind: 'home'; notice?: 'linked' | 'removed' }
  | { kind: 'error'; issue: Issue; desk?: Computer }
  | { kind: 'scan' }
  | { kind: 'pick'; target: Target }
  | { kind: 'enroll'; review: Association; code: string }
  | { kind: 'allow'; desk: Computer; review: Review; target: Target }
  | { kind: 'manage'; desk: Computer; review: Review; granted?: string };

export function useWebAccess() {
  const [page, set] = useState<Page>({ kind: 'loading' });
  const [devices, save] = useState<Computer[]>([]);
  const [working, showWork] = useState(false);
  const focused = useRef(false);
  const foreground = useRef(true);
  const generation = useRef(0);
  // Handlers retained by a native camera, modal or press belong only to
  // the screen that produced them, even if another link is already open.
  const rendered = generation.current;
  const room = useRef<Guest | undefined>(undefined);
  const sending = useRef(false);
  const systemPrompt = useRef(false);

  // Keep the controller in this focused screen only. Retiring a generation
  // before close fences delayed scanner, permission, storage and RPC results.
  const retire = useCallback(() => {
    generation.current++;
    systemPrompt.current = false;
    sending.current = false;
    const old = room.current;
    room.current = undefined;
    old?.close();
    return generation.current;
  }, []);
  const active = useCallback(
    (id: number) => id === generation.current && focused.current && foreground.current,
    [],
  );
  const finish = useCallback(
    (next: Page) => {
      retire();
      showWork(false);
      set(next);
    },
    [retire],
  );
  const home = useCallback(() => {
    const id = retire();
    showWork(false);
    set({ kind: 'loading' });
    void computers().then(
      (list) => {
        if (!active(id)) return;
        save(list);
        set({ kind: 'home' });
      },
      () => {
        if (active(id)) set({ kind: 'error', issue: 'storage' });
      },
    );
  }, [retire, active]);
  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      foreground.current = !AppState.currentState || AppState.currentState === 'active';
      if (foreground.current) home();
      const subscription = AppState.addEventListener('change', (state) => {
        if (state === 'inactive' && systemPrompt.current) return;
        if (state === 'active') {
          if (!foreground.current) {
            foreground.current = true;
            home();
          }
        } else {
          foreground.current = false;
          retire();
          save([]);
          set({ kind: 'loading' });
        }
      });
      return () => {
        focused.current = false;
        subscription.remove();
        retire();
        save([]);
        set({ kind: 'loading' });
      };
    }, [home, retire]),
  );

  function connect(
    input: { desk: Computer; target?: Target } | { key: string; code: string },
    expected = rendered,
  ) {
    if (!active(expected)) return;
    const id = retire();
    const desk = 'desk' in input ? input.desk : undefined;
    const key = 'key' in input ? input.key : input.desk.key;
    const fail = () => {
      if (active(id)) finish({ kind: 'error', issue: sending.current ? 'uncertain' : 'link', desk });
    };
    if (desk && desk.expires <= Date.now()) return fail();
    set({ kind: 'loading' });
    try {
      room.current = joinRoom(key, desk ? 'phone' : 'enroll', {
        opened(guest) {
          if (!active(id)) return guest.close();
          if ('desk' in input) {
            void reviewVisits(guest).then((review) => {
              if (!active(id)) return;
              if (input.target) set({ kind: 'allow', desk: input.desk, target: input.target, review });
              else set({ kind: 'manage', desk: input.desk, review });
            }, fail);
          } else {
            void reviewComputer(guest).then((review) => {
              if (active(id)) set({ kind: 'enroll', code: input.code, review });
            }, fail);
          }
        },
        closed: fail,
      });
    } catch {
      fail();
    }
  }
  function read(token: string, expected = rendered) {
    if (!active(expected)) return;
    const parsed = parseTicket(token);
    if (!parsed) return finish({ kind: 'error', issue: 'invalid' });
    const code = checkDigits(parsed.key);
    const available = devices.filter((item) => item.expires > Date.now());
    if (parsed.lane === 'enroll') {
      if (available.length >= maxComputers) return finish({ kind: 'error', issue: 'full' });
      connect({ key: parsed.key, code }, expected);
    } else {
      const target = { code, token };
      if (!available.length) return finish({ kind: 'error', issue: 'invalid' });
      if (available.length > 1) finish({ kind: 'pick', target });
      else connect({ desk: available[0], target }, expected);
    }
  }
  async function input(source: 'scan' | 'paste', nativeText?: string) {
    if (systemPrompt.current || !active(rendered)) return;
    const id = retire();
    systemPrompt.current = true;
    try {
      if (source === 'paste') {
        const text = nativeText ?? (await Clipboard.getStringAsync());
        if (!active(id)) return;
        if (!text.trim()) return finish({ kind: 'error', issue: 'clipboard' });
        read(text, id);
        return;
      }
      const permission = await Camera.getCameraPermissionsAsync();
      if (!active(id)) return;
      const action = getGatewayCameraPermissionAction(permission);
      const enabled =
        action === 'open-scanner' ||
        (action === 'request-system-permission' && (await Camera.requestCameraPermissionsAsync()).granted);
      if (!active(id)) return;
      if (enabled) set({ kind: 'scan' });
      else finish({ kind: 'error', issue: 'permission' });
    } catch {
      if (active(id)) finish({ kind: 'error', issue: source === 'paste' ? 'clipboard' : 'permission' });
    } finally {
      if (id === generation.current) systemPrompt.current = false;
    }
  }

  async function change(task: (guest: Guest, id: number) => Promise<void>, mutation = true) {
    const guest = room.current,
      id = rendered;
    if (!active(id) || !guest || sending.current) return;
    sending.current = true;
    showWork(true);
    try {
      await task(guest, id);
    } catch (error) {
      if (active(id))
        finish({
          kind: 'error',
          issue: mutation && !(error instanceof VisitUnavailable) ? 'uncertain' : 'link',
          desk: 'desk' in page ? page.desk : undefined,
        });
    } finally {
      if (active(id)) {
        sending.current = false;
        showWork(false);
      }
    }
  }
  function enroll() {
    if (page.kind !== 'enroll') return;
    void change(async (guest, id) => {
      const reply = await ask(guest, 'accept');
      if (!active(id)) return;
      const next = parseComputer({ ...reply, code: page.code }, Date.now());
      if (!next || next.machine !== page.review.machine) throw Error('invalid_computer');
      const saveId = retire();
      try {
        const list = await rememberComputer(next);
        if (!active(saveId)) return;
        save(list);
        finish({ kind: 'home', notice: 'linked' });
      } catch {
        if (active(saveId)) finish({ kind: 'error', issue: 'storage' });
      }
    });
  }
  function allow(picks: number[], write: boolean) {
    if (page.kind !== 'allow' || !picks.length || (write && !page.review.write)) return;
    void change(async (guest, id) => {
      if (page.desk.expires <= Date.now()) throw new VisitUnavailable();
      await ask(guest, 'allow', { ticket: page.target.token, picks, write });
      if (!active(id)) return;
      const review = await reviewVisits(guest);
      if (active(id)) set({ kind: 'manage', desk: page.desk, review, granted: page.target.code });
    });
  }
  function refresh(revoke?: string) {
    if (page.kind !== 'manage') return;
    void change(async (guest, id) => {
      if (revoke) await ask(guest, 'revoke', { id: revoke });
      if (!active(id)) return;
      const review = await reviewVisits(guest);
      if (active(id)) set({ kind: 'manage', desk: page.desk, review });
    }, !!revoke);
  }
  async function forget() {
    if (
      (page.kind !== 'error' && page.kind !== 'manage') ||
      !page.desk ||
      sending.current ||
      !active(rendered)
    )
      return;
    const desk = page.desk;
    const id = retire();
    // Forgetting also works when offline. The host is authoritative over
    // active visits; an offline removal is explicitly local only.
    set({ kind: 'loading' });
    try {
      const list = await removeComputer(desk.key);
      if (!active(id)) return;
      save(list);
      finish({ kind: 'home', notice: 'removed' });
    } catch {
      if (active(id)) finish({ kind: 'error', issue: 'storage' });
    }
  }
  function unlink() {
    if (page.kind === 'error') return void forget();
    if (page.kind !== 'manage') return;
    void change(async (guest, id) => {
      await ask(guest, 'forget');
      if (!active(id)) return;
      sending.current = false;
      await forget();
    });
  }

  const back = useCallback(() => {
    if (active(rendered)) home();
  }, [active, rendered, home]);
  return { page, devices, working, home: back, read, input, connect, enroll, allow, refresh, unlink, retire };
}
