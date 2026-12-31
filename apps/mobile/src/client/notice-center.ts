import { useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { AppState, Linking } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { requireOptionalNativeModule } from 'expo';
import * as Notifications from 'expo-notifications';
import type { FromHost, HostCan, ToHost } from '@clawket/inbox';

type Notify = HostCan['notify'];
type Tap = { room: string; key?: string; draft?: string };
/** Why this phone can never be notified: this build has no service, or the phone has no Google services that work. */
type NoticeWhy = 'build' | 'google' | 'googleUpdate';
export type Push = {
  available: boolean;
  why?: NoticeWhy;
  environment: 'production' | 'sandbox';
  prepare(): Promise<void>;
  rotate(room: string, relay: string): Promise<{ key: string; kid: string }>;
  retain(rooms: string[]): Promise<void>;
  clear(keys: { room: string; key: string }[]): Promise<void>;
  take(): Promise<Tap[]>;
  addListener(event: 'onOpening' | 'onArrived', callback: () => void): { remove(): void };
};

/** `offline`: no linked computer is there to send it. `silent`: it was sent, and nothing came. `why` is worded already. */
type Trial = 'sending' | 'sent' | 'arrived' | 'silent' | 'offline' | { why: string };
export interface NoticeStatus {
  state: 'checking' | 'unavailable' | 'off' | 'on' | 'denied';
  why?: NoticeWhy;
  /** Whether a notification may show the words. */
  body: boolean;
  trial?: Trial;
}
type Tried = Omit<Extract<ToHost, { t: 'push/tried' }>, 't'>;

const PERMITTED = 'clawket.notifications.v1';
const PREVIEWS = 'clawket.notificationPreviews.v1';
const OFFERED = 'clawket.notificationsOffered.v1';
/** The page asks one computer after the other, and each has a minute. */
const ANSWERS_WITHIN = 90_000;
const ARRIVES_WITHIN = 20_000;
const STATES = { no: 'unavailable', ask: 'off', on: 'on', denied: 'denied' } as const;

/** What this phone allows, for the page and for every native screen. Computers are registered by the page alone, which holds their connections. */
export class NoticeCenter {
  private status: NoticeStatus;
  private readonly listeners = new Set<() => void>();
  private inspection = 0;
  private changing = false;
  private notify: Notify = 'no';
  private page?: (message: FromHost) => void;
  private hasComputer = false;
  private trials = 0;
  private stopTrial?: () => void;

  constructor(readonly push = requireOptionalNativeModule<Push>('ClawketPush') ?? undefined) {
    this.status = push?.available ? { state: 'checking', body: false } : { state: 'unavailable', why: push?.why ?? 'build', body: false };
    if (push?.available) push.addListener('onArrived', () => this.arrived());
  }

  get can(): Notify { return this.notify; }
  get isChanging(): boolean { return this.changing; }
  /** Changes with every look at the permission, so that slower work can tell that it is out of date. */
  get ticket(): number { return this.inspection; }
  readonly now = (): NoticeStatus => this.status;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  private show(change: Partial<NoticeStatus>): void {
    this.status = { ...this.status, ...change };
    this.listeners.forEach(listener => listener());
  }

  /** The page that holds the connections, for as long as it is there. */
  attach(page: (message: FromHost) => void, hasComputer: boolean): () => void {
    this.page = page;
    this.hasComputer = hasComputer;
    return () => {
      if (this.page === page) [this.page, this.hasComputer] = [undefined, false];
    };
  }

  isPermitted = async (): Promise<boolean> => await AsyncStorage.getItem(PERMITTED) === '1';

  async inspect(ask?: boolean, show?: boolean): Promise<Notify> {
    const { push } = this;
    if (!push?.available) return 'no';
    const ticket = ++this.inspection;
    const allowed = ask ?? await this.isPermitted();
    const body = show ?? await AsyncStorage.getItem(PREVIEWS) !== '0';
    const settings = ask && show === undefined
      ? await Notifications.requestPermissionsAsync() : await Notifications.getPermissionsAsync();
    const state = !settings.granted && !settings.canAskAgain ? 'denied' : allowed && settings.granted ? 'on' : 'ask';
    if (this.inspection !== ticket) return 'no';
    // A sleeping computer may still be sending with yesterday's keys. Remove those locally first.
    if (state !== 'on' || show === false) await push.retain([]);
    if (state === 'on') await push.prepare();
    if (show !== undefined && state === 'on') await AsyncStorage.setItem(PREVIEWS, body ? '1' : '0');
    if (ask !== undefined) await AsyncStorage.setItem(PERMITTED, state === 'on' ? '1' : '0');
    if (this.inspection !== ticket) return 'no';
    this.notify = state;
    this.show({ state: STATES[state], body });
    return state;
  }

  /** Undefined: another change is under way. Turning it on asks the system, which asks the user only the first time. */
  async change(on: boolean, body?: boolean): Promise<Notify | undefined> {
    if (this.changing) return undefined;
    if (body !== undefined && (!on || this.notify !== 'on')) throw new Error('permission');
    this.changing = true;
    try { return await this.inspect(on, body); }
    finally { this.changing = false; }
  }

  /**
   * The first time a notification would be of use, such as after the user had an assistant do something every day.
   * Asks once in the life of the app, and only when a linked computer could send one.
   */
  async offer(): Promise<void> {
    if (!this.hasComputer || this.changing) return;
    if (await this.inspect() !== 'ask' || await AsyncStorage.getItem(OFFERED)) return;
    await AsyncStorage.setItem(OFFERED, '1');
    await this.change(true);
  }

  /** Has a computer send one, and watches for it. `link`: that computer. Otherwise the first that can. */
  try(link?: string): void {
    if (this.notify !== 'on') return;
    this.stopTrial?.();
    if (!this.page) return this.show({ trial: 'offline' });
    const n = ++this.trials;
    let hasLeft = false;
    const app = AppState.addEventListener('change', state => { hasLeft ||= state !== 'active'; });
    let timer = setTimeout(() => end('offline'), ANSWERS_WITHIN);
    const stop = () => { clearTimeout(timer); app.remove(); };
    const end = (trial?: Trial) => { stop(); this.show({ trial }); };
    this.stopTrial = stop;
    this.answered = tried => {
      if (tried.n !== n || this.status.trial !== 'sending') return;
      if (!tried.ok) return end(tried.why ? { why: tried.why } : 'offline');
      clearTimeout(timer);
      this.show({ trial: 'sent' });
      // While the app was not in front iOS showed it without telling the app.
      timer = setTimeout(() => end(hasLeft ? undefined : 'silent'), ARRIVES_WITHIN);
    };
    this.show({ trial: 'sending' });
    this.page({ t: 'push/try', n, ...(link !== undefined && { link }) });
  }

  answered: (tried: Tried) => void = () => {};

  private arrived(): void {
    if (this.status.trial === undefined) return;
    this.stopTrial?.();
    this.show({ trial: 'arrived' });
  }
}

export const noticeCenter = new NoticeCenter();
/** The state of notifications on this phone, for a native screen. The changes are methods of `noticeCenter`. */
export const useNoticeStatus = (): NoticeStatus => useSyncExternalStore(noticeCenter.subscribe, noticeCenter.now);
export const openNoticeSettings = (): void => void Linking.openSettings().catch(() => {});

/** The one line a screen shows: what the last test came to, or how it stands. */
export function useNoticeLine(): string | undefined {
  const { t } = useTranslation('settings');
  const { state, trial, why } = useNoticeStatus();
  if (state === 'checking') return undefined;
  const lines = {
    build: t('This version of the app can’t receive notifications.'),
    google: t('This phone has no Google services, so notifications can’t arrive.'),
    googleUpdate: t('Turn on or update Google Play services to get notifications.'),
    denied: t('Notifications are off in your phone’s settings.'),
    off: t('Notifications are off.'),
    on: t('Notifications are on.'),
    sending: t('Sending a test…'),
    sent: t('Sent. It arrives in a few seconds.'),
    arrived: t('It arrived.'),
    silent: t('It was sent, but nothing arrived. Check the network and try again.'),
    offline: t('No computer is connected that could send it.'),
  };
  if (state === 'on' && trial) return typeof trial === 'string' ? lines[trial] : trial.why;
  return lines[state === 'unavailable' ? why ?? 'build' : state];
}
