import { describe, expect, it } from 'vitest';
import {
  mayCross,
  parseUp,
  type AskHost,
  type Echo,
  type KeptConv,
  type LinkRef,
  type NativePage,
  type Pic,
  type ToHost,
} from './host';
import type { Item, Me, Turn } from './types';

const RUN = 'r4nd0m';
const pic: Pic = { id: 'p1', name: 'a.png', mime: 'image/png', size: 3 };
const fullPic: Pic = { ...pic, w: 1, h: 2, thumb: 'data:image/png;base64,AA==' };
const link: LinkRef = {
  id: 'l0001020304050607',
  name: 'Studio',
  pub: 'A',
  key: 'B',
  room: 'C',
  invited: 'https://relay.example',
  relay: 'https://relay.example',
  near: [{ host: '192.0.2.1', port: 4000 }],
};
const item: Item = {
  key: 'here/codex:x',
  agent: 'codex',
  title: { say: 'note.untitled' },
  place: { kind: 'none' },
  at: 1,
  pinned: false,
  unread: false,
  state: 'idle',
  line: '',
  mine: false,
};
const turn: Turn = { id: 't1', reply: [{ id: 'm1', text: 'Done.' }] };
const conv: KeptConv = {
  key: item.key,
  at: 1,
  conv: {
    key: item.key,
    item,
    turns: [turn],
    asks: [],
    route: { how: 'send' },
    queued: [],
    unsure: [],
    asOf: 1,
  },
};
const me: Me = { id: 'd1', owner: true, write: true };
const shares = [{ id: 's1', text: 'Hi', pics: [pic.id] }];
const echo: Echo = { nonce: 'n1', shares, text: 'Hi', pics: [], at: 1, state: 'sending' };
const list = {
  host: {
    name: 'Studio',
    version: '4.0.0',
    since: 0,
    onboarded: true,
    ready: true,
    agents: [],
    can: {},
    devices: [],
  },
  me,
  items: [item],
  asOf: 1,
};

type Message = ToHost | AskHost;
/** The least and the most each message may carry, and further forms of its unions. */
const MESSAGES: { readonly [T in Message['t']]: readonly Extract<Message, { t: T }>[] } = {
  hello: [{ t: 'hello', ui: 'build' }],
  painted: [{ t: 'painted', what: 'kept' }],
  drop: [{ t: 'drop', ask: '7' }],
  nav: [
    { t: 'nav', view: 'home', depth: 0, modal: false },
    { t: 'nav', view: 'conv', depth: 1, modal: true, key: item.key },
  ],
  bars: [{ t: 'bars', style: 'auto' }],
  haptic: [{ t: 'haptic', kind: 'tap' }],
  theme: [{ t: 'theme', mode: 'system' }],
  open: [{ t: 'open', url: 'https://example.com' }],
  page: [{ t: 'page', page: { name: 'connections' } }],
  classic: [{ t: 'classic' }],
  'link/save': [{ t: 'link/save', link }],
  'link/drop': [{ t: 'link/drop', id: link.id }],
  'link/checked': [{ t: 'link/checked', id: link.id, state: 'active' }],
  'link/state': [{ t: 'link/state', id: link.id, up: true, agents: ['codex', 'from-the-future'] }],
  'keep/list': [
    { t: 'keep/list', source: 'here' },
    { t: 'keep/list', source: 'here', list },
  ],
  'keep/conv': [
    { t: 'keep/conv', key: item.key },
    { t: 'keep/conv', key: item.key, conv },
    { t: 'keep/conv', key: item.key, conv: { ...conv, cut: true, seen: 2 } },
  ],
  'keep/draft': [
    { t: 'keep/draft', key: 'new' },
    { t: 'keep/draft', key: 'new', draft: { text: 'Hi' } },
    { t: 'keep/draft', key: 'new', draft: { text: 'Hi', pics: [pic, fullPic], shares } },
  ],
  'keep/outbox': [
    { t: 'keep/outbox', outbox: [] },
    {
      t: 'keep/outbox',
      outbox: [
        echo,
        { ...echo, key: item.key, pics: [fullPic], state: 'failed', to: 'unsure', why: 'It broke' },
        { ...echo, create: { agent: 'codex', text: 'Hi', nonce: 'n1' }, why: { say: 'error.offline' } },
      ],
    },
  ],
  'keep/ui': [
    { t: 'keep/ui', ui: {} },
    { t: 'keep/ui', ui: { filter: 'mine', key: item.key, seen: ['here'] } },
  ],
  'keep/pref': [
    { t: 'keep/pref', name: 'sort' },
    { t: 'keep/pref', name: 'sort', value: 'time' },
  ],
  badge: [{ t: 'badge', n: 3 }],
  'push/tried': [
    { t: 'push/tried', n: 1, ok: true },
    { t: 'push/tried', n: 2, ok: false, why: 'It was not sent' },
  ],
  'notices/clear': [{ t: 'notices/clear', keys: [item.key] }],
  opened: [{ t: 'opened' }],
  'share/done': [{ t: 'share/done', id: 's1' }],
  'share/sent': [{ t: 'share/sent', id: 's1' }],
  start: [{ t: 'start', source: 'here', on: true }],
  front: [{ t: 'front', source: 'here', on: false }],
  view: [
    { t: 'view', source: 'here' },
    { t: 'view', source: 'here', key: 'codex:x' },
    { t: 'view', source: 'here', key: 'codex:x', opened: true },
  ],
  'voice/start': [{ t: 'voice/start', key: item.key, at: 1 }],
  'voice/stop': [{ t: 'voice/stop', send: true }],
  'voice/cancel': [{ t: 'voice/cancel' }],
  track: [
    { t: 'track', event: 'seen' },
    { t: 'track', event: 'seen', props: { a: 'b', c: 1, d: false } },
  ],
  log: [{ t: 'log', code: 'E1' }],

  source: [
    { t: 'source', source: 'here', name: 'stop', params: { key: 'codex:x' } },
    { t: 'source', source: 'here', name: 'push/test', params: {} },
  ],
  bytes: [
    { t: 'bytes', source: 'here', ref: 'f1' },
    { t: 'bytes', source: 'here', ref: 'f1', part: 'small' },
    { t: 'bytes', source: 'here', ref: 'f1', part: { at: 0, n: 262144 } },
  ],
  kept: [{ t: 'kept', key: item.key }],
  wallpaper: [{ t: 'wallpaper', id: 'w1' }],
  paste: [{ t: 'paste' }],
  pic: [{ t: 'pic', id: 'p1', at: 0, n: 1 }],
  copy: [
    { t: 'copy', text: 'Hi' },
    { t: 'copy', text: 'Hi', html: '<b>Hi</b>' },
  ],
  pick: [{ t: 'pick', from: 'camera', max: 1 }],
  folder: [{ t: 'folder' }],
  scan: [{ t: 'scan' }],
  share: [{ t: 'share' }, { t: 'share', text: 'Hi', url: 'https://example.com' }],
  poster: [
    { t: 'poster', key: item.key, turns: [turn] },
    { t: 'poster', key: item.key, turns: [], usage: true },
  ],
  file: [
    { t: 'file', id: 'f1', name: 'a.txt', mime: 'text/plain', data: 'AA==', more: false, then: 'save' },
    { t: 'file', id: 'f2', at: 128, name: 'b.pdf', mime: 'application/pdf', data: 'AA==', more: true, then: 'share' },
  ],
  pro: [
    { t: 'pro', feature: 'agents' },
    { t: 'pro', feature: 'agents', key: item.key },
  ],
  free: [{ t: 'free', source: 'here', agent: 'codex' }],
  push: [{ t: 'push', on: true }, { t: 'push', on: true, body: false }],
  'push/reg': [{ t: 'push/reg', link: link.id }],
  favorite: [{ t: 'favorite', key: item.key, turn: 't1', reply: 'm1', text: 'Done.', on: true }],
  favorites: [{ t: 'favorites', key: item.key }],
  'link/new': [{ t: 'link/new', pub: 'A' }],
  'link/dh': [{ t: 'link/dh', link: link.id, pub: 'A' }],
};
const PAGES: { readonly [N in NativePage['name']]: NativePage } = {
  connections: { name: 'connections' },
  'openclaw-direct': { name: 'openclaw-direct' },
  account: { name: 'account' },
  appearance: { name: 'appearance' },
  'bridge-update': { name: 'bridge-update' },
  'release-notes': { name: 'release-notes' },
  help: { name: 'help' },
  favorites: { name: 'favorites' },
  archives: { name: 'archives' },
  connect: { name: 'connect', how: 'scan' },
  connection: { name: 'connection', source: 'c1' },
  'account-section': { name: 'account-section', section: 'pro' },
  agent: { name: 'agent', source: 'here', agent: 'codex', section: 'channels-devices', action: 'add' },
  sessions: { name: 'sessions', source: 'here', agent: 'codex' },
  thread: { name: 'thread', key: item.key, at: 't1', draft: 'Hi' },
};

const envelope = (message: { t: string }) => ({
  v: 1,
  run: message.t === 'hello' ? '' : RUN,
  ask: '12',
  ...message,
});
const parse = (value: unknown) => parseUp(JSON.stringify(value), RUN);
const all: Message[] = Object.values(MESSAGES).flat();
const named = all.map((message): [string, Message] => [message.t, message]);

describe('a message of the page', () => {
  it('does not accept a string instead of a notification privacy setting', () => {
    expect(parse({ ...envelope({ t: 'push' }), on: true, body: 'false' })).toBeUndefined();
  });

  it.each(named)('%s is read', (_name, message) => {
    expect(parse(envelope(message))).toEqual(envelope(message));
  });

  it.each(named)('%s with a field of another type is dropped', (_name, message) => {
    const fields = Object.keys(message).filter((name) => name !== 't' && name !== 'params');
    for (const field of fields) {
      expect(parse({ ...envelope(message), [field]: [[]] }), field).toBeUndefined();
    }
  });

  it.each(Object.values(MESSAGES).map((forms): [string, Message] => [forms[0].t, forms[0]]))(
    '%s without a field it needs is dropped',
    (_name, message) => {
      for (const field of Object.keys(message).filter((name) => name !== 'params')) {
        expect(parse({ ...envelope(message), [field]: undefined }), field).toBeUndefined();
      }
    },
  );

  it.each(Object.values(PAGES))('opens the native page $name', (page) => {
    expect(parse(envelope({ t: 'page', page } as Message))).toMatchObject({ page });
    for (const field of Object.keys(page)) {
      const wrong = { ...page, [field]: 7 };
      expect(parse(envelope({ t: 'page', page: wrong } as unknown as Message)), field).toBeUndefined();
    }
  });

  it('ignores fields it does not know', () => {
    const message = { ...envelope({ t: 'opened' }), later: { a: 1 } };
    expect(parse(message)).toEqual(message);
  });

  it.each([
    ['another version', { v: 2 }],
    ['no version', { v: undefined }],
    ['another page load', { run: 'older' }],
    ['no page load', { run: '' }],
    ['a page load of another type', { run: 7 }],
  ])('drops %s', (_name, change) => {
    expect(parse({ ...envelope({ t: 'opened' }), ...change })).toBeUndefined();
  });

  it('takes `hello` only without a page load', () => {
    expect(parse({ v: 1, run: RUN, t: 'hello', ui: 'build' })).toBeUndefined();
  });

  it.each(['', '{', 'null', '7', '"opened"', '[]', '{"v":1}', '{"v":1,"run":"r4nd0m","t":["opened"]}'])(
    'drops %j',
    (message) => {
      expect(parseUp(message, RUN)).toBeUndefined();
    },
  );

  it('ignores an unknown message and answers an unknown ask', () => {
    for (const t of ['later/thing', 'constructor', '__proto__', '']) {
      expect(parse({ v: 1, run: RUN, t })).toBeUndefined();
      expect(parse({ v: 1, run: RUN, t, ask: '12' })).toEqual({ unsupported: '12' });
    }
    expect(parse({ v: 1, run: RUN, t: 'later/thing', ask: 12 })).toBeUndefined();
  });

  it('answers an unknown command, and drops a known ask without a number', () => {
    const command = { v: 1, run: RUN, t: 'source', source: 'here', name: 'later', params: {} };
    expect(parse({ ...command, ask: '12' })).toEqual({ unsupported: '12' });
    expect(parse({ ...command, ask: '12', name: 'constructor' })).toEqual({ unsupported: '12' });
    expect(parse({ ...command, ask: '12', name: 7 })).toBeUndefined();
    expect(parse({ ...command, name: 'stop' })).toBeUndefined();
  });

  it('keeps any text as it is', () => {
    const text = 'a\u2028b\u2029`${c}` </script> \u0000 \ud83d\udc31';
    expect(parse(envelope({ t: 'copy', text } as Message))).toMatchObject({ text });
  });
});

describe('the size of a message', () => {
  const LARGEST = 512 * 1024;

  it('counts bytes, not characters', () => {
    expect(mayCross('a'.repeat(LARGEST))).toBe(true);
    expect(mayCross('a'.repeat(LARGEST + 1))).toBe(false);
    expect(mayCross('é'.repeat(LARGEST / 2))).toBe(true);
    expect(mayCross('é'.repeat(LARGEST / 2) + 'a')).toBe(false);
    expect(mayCross('\ud83d\udc31'.repeat(LARGEST / 4))).toBe(true);
    expect(mayCross('\ud83d\udc31'.repeat(LARGEST / 4) + 'a')).toBe(false);
    expect(mayCross('中'.repeat(LARGEST / 3))).toBe(true);
    expect(mayCross('中'.repeat(LARGEST / 3) + 'aaa')).toBe(false);
  });

  it('drops a message that is too large', () => {
    const copy = (length: number) => envelope({ t: 'copy', text: 'a'.repeat(length) } as Message);
    const around = JSON.stringify(copy(0)).length;
    expect(parse(copy(LARGEST - around))).toBeDefined();
    expect(parse(copy(LARGEST - around + 1))).toBeUndefined();
  });
});
