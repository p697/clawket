import { basename } from 'node:path';
import { Refused, type Command, type Conv, type Item, type Params, type Result, type SourceEvent } from '@clawket/inbox';
import { afterEach, vi } from 'vitest';
import { Hub, type Attached, type HubOptions } from '../src/hub';
import type { Viewer } from '../src/scope';
import { Queue } from '../src/store/queue';
import { Receipts } from '../src/store/receipts';
import { State } from '../src/store/state';
import type { FakeBackend } from './fake-backend';
import { temporaryHome } from './home';

export const OWNER: Viewer = { id: 'owner', name: 'This computer', owner: true, write: true, scope: 'all' };
export const PHONE: Viewer = { id: 'phone', name: 'Phone', owner: false, write: true, scope: 'all' };

/** What a window has heard. */
export class Page {
  readonly events: SourceEvent[] = [];
  attached!: Attached;

  of<T extends SourceEvent['t']>(t: T): Extract<SourceEvent, { t: T }>[] {
    return this.events.filter((event): event is Extract<SourceEvent, { t: T }> => event.t === t);
  }

  /** The row as the page has it by now. */
  item(key: string): Item | undefined {
    let item: Item | undefined;
    for (const event of this.events) {
      if (event.t === 'hello' || event.t === 'items') item = event.items.find((one) => one.key === key) ?? item;
      if (event.t === 'item' && event.item.key === key) item = event.item;
      if (event.t === 'gone' && event.key === key) item = undefined;
    }
    return item;
  }

  conv(key: string): Conv | undefined {
    return this.of('conv').filter(({ conv }) => conv.key === key).at(-1)?.conv;
  }
}

export interface FakeHub {
  hub: Hub;
  home: string;
  state: State;
  receipts: Receipts;
  queue: Queue;
  devices: Map<string, Viewer>;
  logged: unknown[];
  page(viewer?: Viewer): Page;
  ask<C extends Command>(name: C, params: Params<C>, viewer?: Viewer): Promise<Result<C>>;
  /** The code it was refused with. */
  refusal<C extends Command>(name: C, params: Params<C>, viewer?: Viewer): Promise<string>;
  send(key: string, text: string, more?: Partial<Params<'send'>>, viewer?: Viewer): Promise<Result<'send'>>;
  /** As a crash leaves it: nothing is written and nothing is heard afterwards. */
  crash(): void;
}

export const SHELF: HubOptions['shelf'] = {
  desk: () => ({ path: () => undefined, put: () => undefined, prs: () => [], mentions: () => ({ files: [], prs: [] }) }),
  carried: () => undefined,
  shown: (_, { mime, name }) => ({ name, image: mime.startsWith('image/') }),
  load: async (file) => {
    if ('upload' in file && file.upload === 'gone') throw new Refused({ say: 'error.uploadGone' });
    return { name: file.name, mime: file.mime, data: new Uint8Array(1) };
  },
};
/** As a disk answers that has a fault. */
export const broken = () => Promise.reject(Object.assign(new Error('Something private'), { code: 'EIO' }));

const open: FakeHub[] = [];
afterEach(() => {
  for (const one of open.splice(0)) one.crash();
});

export const nonce = (text: string): string => `nonce-${text.replace(/[^a-z0-9]/gi, '-')}`.padEnd(20, '-');

export async function startHub(backends: FakeBackend[], more: Partial<HubOptions> & { home?: string; waits?: false } = {}): Promise<FakeHub> {
  const { home = temporaryHome(), waits, ...options } = more;
  const state = new State(home);
  const receipts = new Receipts(home);
  const queue = new Queue(home, receipts);
  const devices = new Map([OWNER, PHONE].map((viewer) => [viewer.id, viewer]));
  const logged: unknown[] = [];
  const hub = new Hub({
    state, receipts, queue, backends,
    shelf: SHELF,
    places: { of: (folder) => ({ id: `project-${basename(folder)}`, name: basename(folder), path: folder, root: folder }) },
    device: (id) => devices.get(id),
    host: () => ({ name: 'Computer', version: '1.0.0', devices: [], can: {} }),
    isKeen: () => false,
    log: (event) => logged.push(event),
    ...options,
  });
  const started = hub.start();
  if (waits !== false) await started;
  const fake: FakeHub = {
    hub, home, state, receipts, queue, devices, logged,
    page: (viewer = OWNER) => {
      const page = new Page();
      page.attached = hub.attach(viewer, (event) => page.events.push(structuredClone(event)));
      return page;
    },
    ask: (name, params, viewer = OWNER) => hub.ask(viewer, name, params),
    refusal: async (name, params, viewer = OWNER) => {
      try {
        return `answered ${JSON.stringify(await hub.ask(viewer, name, params))}`;
      } catch (error) {
        return error instanceof Refused ? error.why.say : `failed with ${String(error)}`;
      }
    },
    send: (key, text, params = {}, viewer = OWNER) => hub.ask(viewer, 'send', { key, text, nonce: nonce(text), ...params }),
    crash: () => {
      queue.end();
      receipts.end();
      state.end();
      void hub.stop();
    },
  };
  open.push(fake);
  return fake;
}

/** Lets everything that is due by then happen. */
export const pass = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);
