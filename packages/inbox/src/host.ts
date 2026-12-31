/**
 * What the page and the shell that hosts it say to each other. The `connectHost` adapters are in
 * packages/ui/src/host. No private key of a device ever appears here.
 */
import type { Access } from './access';
import { isCommand } from './commands';
import type { Command, Delivered, Params } from './commands';
import type { Look } from './look';
import type { Division } from './layout';
import type { Say, Text } from './say';
import type { SourceEvent } from './source';
import type { AgentId, Conv, Host, Item, Me, Near, PushReg, Turn } from './types';

/** Page to shell. `run` is '' in `hello`. `ask` is the number of an `AskHost`, unique per page load. */
export type Up = { v: 1; run: string; ask?: string } & (ToHost | AskHost);
/** Shell to page. `run` is random per page load. */
export type Down = { v: 1; run: string } & FromHost;
export type AskCode =
  | 'cancelled'
  | 'denied'
  | 'unsupported'
  | 'busy'
  /** A source's `Refused`, in `why`. */
  | 'refused'
  /** Outcome unknown. */
  | 'failed';

/** A file the user picked. The shell holds the bytes under `id`. */
export interface Pic {
  id: string;
  name: string;
  mime: string;
  size: number;
  w?: number;
  h?: number;
  /** A data: URL of at most 40 KB. */
  thumb?: string;
}
/** A linked computer. */
export interface LinkRef {
  /** Its source id. */
  id: string;
  name: string;
  /** The computer's public key. */
  pub: string;
  /** This device's public key. */
  key: string;
  room: string;
  /** Original relay origin, unaffected by subsequent changes of address. */
  invited: string;
  relay: string;
  near: Near[];
}
/** CSS pixels. */
export interface Insets {
  division?: Division;
  top: number;
  right: number;
  /** 0 while a keyboard is up. */
  bottom: number;
  left: number;
  /** How much of the page the keyboard covers: 0 when none, or when the shell shortened the page. */
  keyboard: number;
}
export interface HostState {
  kind: 'phone' | 'desktop' | 'web';
  os: 'ios' | 'android' | 'mac' | 'windows' | 'linux' | 'web';
  form: 'phone' | 'tablet' | 'window';
  device: string;
  version: string;
  language: string;
  rtl: boolean;
  online: boolean;
  look: Look;
  insets: Insets;
  access: Access;
  can: HostCan;
  /** Absent on a build with no official link service configured. */
  linkService?: { environment: 'production' | 'preview'; origin: string };
  links: LinkRef[];
  /** The page lies below the shell's own home and can go back to it. */
  nested?: true;
  /** Fingerprints of the 3.x pairings the shell shows itself. The page leaves these Agents of a linked computer out. */
  native?: string[];
  /** The ones the shell carries. */
  sources: { id: string; kind: 'local' | 'connection' }[];
  last?: Kept;
  prefs: Record<string, string>;
  open?: Open;
}
/** An `AbortSignal` fits. */
export interface Cancel {
  readonly aborted: boolean;
  addEventListener(type: 'abort', done: () => void): void;
}
/** The fields are current values, updated before listeners run. */
export interface UiHost extends Readonly<HostState> {
  send(m: ToHost): void;
  on(f: (m: FromHost) => void): () => void;
  ask<K extends AskHost['t']>(m: Extract<AskHost, { t: K }>, cancel?: Cancel): Promise<Answers[K]>;
}
export interface HostCan extends Record<
  | 'voice'
  | 'camera'
  | 'library'
  | 'files'
  | 'folder'
  | 'paste'
  | 'scan'
  | 'share'
  | 'save'
  | 'preview'
  | 'poster'
  | 'favorites'
  | 'haptics'
  | 'badge',
  boolean
> {
  notify: 'no' | 'ask' | 'on' | 'denied';
  notifyBody?: boolean;
  pages: NativePage['name'][];
}

/** What the shell keeps for the page, enough for a first frame without any connection. */
export interface Kept {
  v: 1;
  at: number;
  lists: Record<string, { host: Host; me: Me; items: Item[]; asOf: number }>;
  conv?: KeptConv;
  /** By key; `new` for the new-conversation page. */
  drafts: Record<string, Draft>;
  outbox: Echo[];
  ui: { filter?: string; key?: string; seen?: string[] };
}
export interface SharedContent { id: string; text: string; pics: string[] }
export interface Draft {
  shares?: SharedContent[];
  text: string;
  pics?: Pic[];
}
export interface KeptConv {
  key: string;
  conv: Conv;
  at: number;
  cut?: true;
  seen?: number;
}
/** A message of this device that no `Conv` shows yet. */
export interface Echo {
  shares?: SharedContent[];
  nonce: string;
  key?: string;
  create?: Params<'create'>;
  text: string;
  pics: Pic[];
  at: number;
  /** sent: accepted, not in a `Conv` yet. */
  state: 'sending' | 'sent' | 'unsure' | 'failed';
  to?: Delivered;
  why?: Text;
}

export type AgentSection =
  | 'identity'
  | 'models'
  | 'skills'
  | 'cron'
  | 'files'
  | 'usage'
  | 'connection'
  | 'openclaw'
  | 'tools'
  | 'plugins'
  | 'channels-devices'
  | 'logs';
export type NativePage =
  | {
      name:
        | 'connections'
        | 'openclaw-direct'
        | 'account'
        | 'appearance'
        | 'bridge-update'
        | 'release-notes'
        | 'help'
        | 'favorites'
        | 'archives';
    }
  | { name: 'connect'; how?: 'scan' | 'code' | 'photo' }
  | { name: 'connection'; source: string }
  | { name: 'account-section'; section: 'pro' | 'help' | 'community' | 'about' | 'developer' }
  | { name: 'agent'; source: string; agent: string; section?: AgentSection; action?: string }
  | { name: 'sessions'; source: string; agent: string }
  | { name: 'thread'; key: string; at?: string; draft?: string };

/** What a notification, a widget, a link or a share leads to. Kept until `opened`. */
export type Open =
  | { do: 'home' }
  | { do: 'conv'; key: string; draft?: string; at?: string }
  | { do: 'new'; key?: string; draft?: string; start?: 'voice' | 'skills' | 'camera' | 'photos' }
  | { do: 'share'; id: string; text: string; pics: Pic[] }
  | { do: 'pair'; link: string };

export type ToHost =
  /** `ui` is the build id. */
  | { t: 'hello'; ui: string }
  | { t: 'painted'; what: 'kept' | 'live' | 'start' }
  /** The page no longer waits for that ask. */
  | { t: 'drop'; ask: string }
  | {
      t: 'nav';
      view: 'home' | 'conv' | 'new' | 'find' | 'start' | 'other';
      depth: number;
      modal: boolean;
      key?: string;
    }
  | { t: 'bars'; style: 'auto' | 'light' | 'dark' }
  | { t: 'haptic'; kind: 'tap' | 'select' | 'success' | 'warning' | 'error' }
  | { t: 'theme'; mode: Look['mode'] }
  | { t: 'open'; url: string }
  | { t: 'page'; page: NativePage }
  /** Back to the home of the shell. Only a nested page says it. */
  | { t: 'leave' }
  | { t: 'link/save'; link: LinkRef }
  | { t: 'link/drop'; id: string }
  | { t: 'link/checked'; id: string; state: 'active' | 'stranger' | 'later' }
  /** `agents`: the ones that are ready. */
  | { t: 'link/state'; id: string; up: boolean; agents: AgentId[]; covered?: string[] }
  | { t: 'keep/list'; source: string; list?: Kept['lists'][string] }
  | { t: 'keep/conv'; key: string; conv?: KeptConv }
  | { t: 'keep/draft'; key: string; draft?: Draft }
  | { t: 'keep/outbox'; outbox: Echo[] }
  | { t: 'keep/ui'; ui: Kept['ui'] }
  | { t: 'keep/pref'; name: string; value?: string }
  | { t: 'badge'; n: number }
  /** What came of `push/try`. `why` is worded, and absent when no linked computer is there. */
  | { t: 'push/tried'; n: number; ok: boolean; why?: string }
  | { t: 'notices/clear'; keys: string[] }
  | { t: 'opened' }
  | { t: 'share/done'; id: string }
  | { t: 'share/sent'; id: string }
  | { t: 'start'; source: string; on: boolean }
  | { t: 'front'; source: string; on: boolean }
  /** As in `Source.view`. */
  | { t: 'view'; source: string; key?: string; opened?: true }
  | { t: 'voice/start'; key: string; at: number }
  | { t: 'voice/stop'; send: boolean }
  | { t: 'voice/cancel' }
  | { t: 'track'; event: string; props?: Record<string, string | number | boolean> }
  | { t: 'log'; code: string };

export type AskHost =
  | { t: 'source'; source: string; name: Command; params: unknown }
  | { t: 'bytes'; source: string; ref: string; part?: { at: number; n: number } | 'small' }
  | { t: 'kept'; key: string }
  | { t: 'wallpaper'; id: string }
  | { t: 'paste' }
  | { t: 'pic'; id: string; at: number; n: number }
  | { t: 'copy'; text: string; html?: string }
  | { t: 'pick'; from: 'camera' | 'library' | 'files'; max: number }
  | { t: 'folder' }
  | { t: 'scan'; raw?: string }
  | { t: 'share'; text?: string; url?: string }
  | { t: 'poster'; key: string; turns: Turn[]; usage?: true }
  | {
      t: 'file';
      id: string;
      /** Byte offset before decoding this part. A single part may omit it. */
      at?: number;
      name: string;
      mime: string;
      data: string;
      more: boolean;
      then: 'preview' | 'share' | 'save';
    }
  | { t: 'pro'; feature: string; key?: string }
  | { t: 'free'; source: string; agent: string }
  | { t: 'push'; on: boolean; body?: boolean }
  | { t: 'push/reg'; link: string }
  | { t: 'favorite'; key: string; turn: string; reply: string; text: string; on: boolean }
  | { t: 'favorites'; key: string }
  | { t: 'link/new'; pub: string }
  | { t: 'link/dh'; link: string; pub: string };

export interface Answers {
  source: unknown;
  bytes: { data: string; mime?: string; name?: string; size?: number };
  kept: KeptConv | null;
  wallpaper: { mime: string; data: string };
  paste: { text?: string; pics: Pic[] };
  pic: { data: string; more: boolean };
  copy: true;
  pick: Pic[];
  folder: { path: string };
  scan: string;
  share: { done: boolean };
  poster: { done: boolean };
  file: true;
  pro: { open: boolean };
  free: Access;
  push: HostCan['notify'];
  'push/reg': PushReg | null;
  favorite: true;
  favorites: string[];
  'link/new': { id: string; key: string };
  'link/dh': { secret: string };
}

export type FromHost =
  | { t: 'boot/outbox'; id: string; outbox: Echo[] }
  | ({ t: 'boot'; run: string; outboxId?: string } & HostState)
  | { t: 'answer'; ask: string; ok: true; r: unknown }
  | { t: 'answer'; ask: string; ok: false; code: AskCode; why?: Say }
  | { t: 'look'; look: Look }
  | { t: 'insets'; insets: Insets }
  | { t: 'language'; language: string; rtl: boolean }
  | { t: 'back' }
  | { t: 'top' }
  | { t: 'active'; on: boolean }
  | { t: 'cover'; on: boolean }
  | { t: 'net'; online: boolean }
  | { t: 'trim' }
  | { t: 'access'; access: Access }
  | { t: 'can'; can: HostCan }
  | { t: 'links'; links: LinkRef[] }
  /** The home of the shell has come or gone, or shows other Agents itself. */
  | { t: 'nested'; on: boolean; native: string[] }
  | { t: 'link/check'; link: LinkRef }
  | { t: 'open'; open: Open }
  | { t: 'push' }
  /** Has a linked computer send a test. `n` comes back with `push/tried`. */
  | { t: 'push/try'; n: number; link?: string }
  /** `draft` and `pref` changed in another window. */
  | { t: 'draft'; key: string; draft?: Draft }
  | { t: 'pref'; name: string; value?: string }
  | {
      t: 'voice';
      key: string;
      state: 'starting' | 'on' | 'writing' | 'done' | 'failed';
      level?: number;
      ms?: number;
      text?: string;
      send?: boolean;
      why?: Say;
      kept?: true;
    }
  | { t: 'sources'; sources: HostState['sources'] }
  | { t: 'source'; source: string; event: SourceEvent };

/**
 * A guard for exactly T. The unused member makes the type invariant, so a check that misses a member of a
 * union, or forgets that a field is optional, does not compile.
 */
interface Check<T> {
  (value: unknown): value is T;
  readonly exactly?: (value: T) => T;
}
type Checks<T> = { readonly [K in keyof T]-?: Check<T[K]> };
/** What the member of the union U with the tag V carries beside its tag. */
type Rest<U, Tag extends PropertyKey, V> = U extends { readonly [K in Tag]: infer Own }
  ? V extends Own
    ? Omit<U, Tag>
    : never
  : never;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
/** Unknown fields are ignored. */
const fits = (checks: object, value: Record<string, unknown>): boolean =>
  Object.entries(checks).every(([name, check]) => (check as (field: unknown) => boolean)(value[name]));

const text: Check<string> = (value): value is string => typeof value === 'string';
const number: Check<number> = (value): value is number => Number.isFinite(value);
const flag: Check<boolean> = (value): value is boolean => typeof value === 'boolean';
const anything: Check<unknown> = (_value): _value is unknown => true;
const oneOf =
  <T extends string | boolean>(...allowed: readonly T[]): Check<T> =>
  (value): value is T =>
    allowed.some((entry) => entry === value);
const optional =
  <T>(check: Check<T>): Check<T | undefined> =>
  (value): value is T | undefined =>
    value === undefined || check(value);
const either =
  <A, B>(one: Check<A>, other: Check<B>): Check<A | B> =>
  (value): value is A | B =>
    one(value) || other(value);
const listOf =
  <T>(entry: Check<T>): Check<T[]> =>
  (value): value is T[] =>
    Array.isArray(value) && value.every((each) => entry(each));
const mapOf =
  <T>(entry: Check<T>): Check<Record<string, T>> =>
  (value): value is Record<string, T> =>
    isRecord(value) && Object.values(value).every((each) => entry(each));
const shape =
  <T>(checks: Checks<T>): Check<T> =>
  (value): value is T =>
    isRecord(value) && fits(checks, value);
/** For what the page made and the shell only stores and returns: checks no more than the shell reads. */
const copyOf =
  <T>(checks: Partial<Checks<T>>): Check<T> =>
  (value): value is T =>
    isRecord(value) && fits(checks, value);

const pic = shape<Pic>({
  id: text,
  name: text,
  mime: text,
  size: number,
  w: optional(number),
  h: optional(number),
  thumb: optional(text),
});
const shares = optional(listOf(shape<SharedContent>({ id: text, text, pics: listOf(text) })));
const draft = shape<Draft>({ text, pics: optional(listOf(pic)), shares });
const link = shape<LinkRef>({
  id: text,
  name: text,
  pub: text,
  key: text,
  room: text,
  invited: text,
  relay: text,
  near: listOf(shape<Near>({ host: text, port: number })),
});
const list = shape<Kept['lists'][string]>({
  host: copyOf<Host>({ name: text }),
  me: copyOf<Me>({ id: text }),
  items: listOf(copyOf<Item>({ key: text, agent: text, at: number })),
  asOf: number,
});
const keptConv = shape<KeptConv>({
  key: text,
  conv: copyOf<Conv>({ key: text }),
  at: number,
  cut: optional(oneOf(true)),
  seen: optional(number),
});
const echo = shape<Echo>({
  shares,
  nonce: text,
  key: optional(text),
  create: optional(copyOf<Params<'create'>>({ agent: text })),
  text,
  pics: listOf(pic),
  at: number,
  state: oneOf('sending', 'sent', 'unsure', 'failed'),
  to: optional(oneOf('sent', 'steered', 'official', 'waiting', 'unsure')),
  why: optional(either(text, copyOf<Say>({ say: text }))),
});

const PAGES: { readonly [N in NativePage['name']]: Checks<Rest<NativePage, 'name', N>> } = {
  connections: {},
  'openclaw-direct': {},
  account: {},
  appearance: {},
  'bridge-update': {},
  'release-notes': {},
  help: {},
  favorites: {},
  archives: {},
  connect: { how: optional(oneOf('scan', 'code', 'photo')) },
  connection: { source: text },
  'account-section': { section: oneOf('pro', 'help', 'community', 'about', 'developer') },
  agent: {
    source: text,
    agent: text,
    section: optional(
      oneOf(
        'identity',
        'models',
        'skills',
        'cron',
        'files',
        'usage',
        'connection',
        'openclaw',
        'tools',
        'plugins',
        'channels-devices',
        'logs',
      ),
    ),
    action: optional(text),
  },
  sessions: { source: text, agent: text },
  thread: { key: text, at: optional(text), draft: optional(text) },
};
const page: Check<NativePage> = (value): value is NativePage =>
  isRecord(value) && text(value.name) && Object.hasOwn(PAGES, value.name)
    ? fits(PAGES[value.name as NativePage['name']], value)
    : false;

const TO_HOST: { readonly [T in ToHost['t']]: Checks<Rest<ToHost, 't', T>> } = {
  hello: { ui: text },
  painted: { what: oneOf('kept', 'live', 'start') },
  drop: { ask: text },
  nav: {
    view: oneOf('home', 'conv', 'new', 'find', 'start', 'other'),
    depth: number,
    modal: flag,
    key: optional(text),
  },
  bars: { style: oneOf('auto', 'light', 'dark') },
  haptic: { kind: oneOf('tap', 'select', 'success', 'warning', 'error') },
  theme: { mode: oneOf('light', 'dark', 'system') },
  open: { url: text },
  page: { page },
  leave: {},
  'link/save': { link },
  'link/drop': { id: text },
  'link/checked': { id: text, state: oneOf('active', 'stranger', 'later') },
  'link/state': { id: text, up: flag, agents: listOf(text), covered: optional(listOf(text)) },
  'keep/list': { source: text, list: optional(list) },
  'keep/conv': { key: text, conv: optional(keptConv) },
  'keep/draft': { key: text, draft: optional(draft) },
  'keep/outbox': { outbox: listOf(echo) },
  'keep/ui': {
    ui: shape<Kept['ui']>({ filter: optional(text), key: optional(text), seen: optional(listOf(text)) }),
  },
  'keep/pref': { name: text, value: optional(text) },
  badge: { n: number },
  'push/tried': { n: number, ok: flag, why: optional(text) },
  'notices/clear': { keys: listOf(text) },
  opened: {},
  'share/done': { id: text },
  'share/sent': { id: text },
  start: { source: text, on: flag },
  front: { source: text, on: flag },
  view: { source: text, key: optional(text), opened: optional(oneOf(true)) },
  'voice/start': { key: text, at: number },
  'voice/stop': { send: flag },
  'voice/cancel': {},
  track: { event: text, props: optional(mapOf(either(either(text, number), flag))) },
  log: { code: text },
};
const ASK_HOST: { readonly [T in AskHost['t']]: Checks<Rest<AskHost, 't', T>> } = {
  source: {
    source: text,
    name: (value): value is Command => text(value) && isCommand(value),
    params: anything,
  },
  bytes: {
    source: text,
    ref: text,
    part: optional(either(shape<{ at: number; n: number }>({ at: number, n: number }), oneOf('small'))),
  },
  kept: { key: text },
  wallpaper: { id: text },
  paste: {},
  pic: { id: text, at: number, n: number },
  copy: { text, html: optional(text) },
  pick: { from: oneOf('camera', 'library', 'files'), max: number },
  folder: {},
  scan: { raw: optional(text) },
  share: { text: optional(text), url: optional(text) },
  poster: { key: text, turns: listOf(copyOf<Turn>({ id: text })), usage: optional(oneOf(true)) },
  file: {
    id: text,
    at: optional(number),
    name: text,
    mime: text,
    data: text,
    more: flag,
    then: oneOf('preview', 'share', 'save'),
  },
  pro: { feature: text, key: optional(text) },
  free: { source: text, agent: text },
  push: { on: flag, body: optional(flag) },
  'push/reg': { link: text },
  favorite: { key: text, turn: text, reply: text, text, on: flag },
  favorites: { key: text },
  'link/new': { pub: text },
  'link/dh': { link: text, pub: text },
};

const LARGEST = 512 * 1024;
/** Whether a message may cross, either way. It counts UTF-8 bytes. */
export function mayCross(message: string): boolean {
  if (message.length > LARGEST) return false;
  if (message.length * 3 <= LARGEST) return true;
  let bytes = 0;
  // A surrogate pair is one character of four bytes.
  for (const character of message) {
    const code = character.codePointAt(0) ?? 0;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes <= LARGEST;
}

/**
 * Reads one message of the page. The shell also checks which address it came from.
 *
 * `undefined`: drop it. `unsupported`: an ask of this number that the shell does not know, to be answered
 * with that code.
 */
export function parseUp(message: string, run: string): Up | { unsupported: string } | undefined {
  if (!mayCross(message)) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(message);
  } catch {
    return undefined;
  }
  if (!isRecord(value) || value.v !== 1 || !text(value.t)) return undefined;
  const { t, ask } = value;
  if (value.run !== (t === 'hello' ? '' : run)) return undefined;

  if (Object.hasOwn(TO_HOST, t)) {
    return fits(TO_HOST[t as ToHost['t']], value) ? (value as Up) : undefined;
  }
  if (!text(ask)) return undefined;
  if (!Object.hasOwn(ASK_HOST, t)) return { unsupported: ask };
  if (t === 'source' && text(value.name) && !isCommand(value.name)) return { unsupported: ask };
  return fits(ASK_HOST[t as AskHost['t']], value) ? (value as Up) : undefined;
}
