import { basename } from 'node:path';
import { Refused, type Command, type Conv, type Item, type Params, type Result, type Say, type SourceEvent } from '@clawket/inbox';
import { afterEach, vi } from 'vitest';
import type { Backend } from '../src/backend';
import { Gate, type LinkSide } from '../src/gate';
import { Hub, type HubOptions } from '../src/hub';
import { OWNER, type Receiver } from '../src/permissions';
import { Queue } from '../src/store/queue';
import { Receipts } from '../src/store/receipts';
import { State } from '../src/store/state';
import { temporaryHome } from './home';

export { OWNER };
export const PHONE: Receiver = { id: 'phone', name: 'Phone', owner: false, write: true, scope: 'all' };

/** What a window has heard. */
export class Page {
  readonly events: SourceEvent[] = [];
  gate!: Gate;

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

/** A hub with the gate in front of it, as every window and every device has it. */
export interface FakeHub {
  hub: Hub;
  home: string;
  state: State;
  receipts: Receipts;
  queue: Queue;
  /** Whoever asks or looks is in here from then on. Another entry changes its rights, none removes it. */
  devices: Map<string, Receiver>;
  logged: unknown[];
  page(viewer?: Receiver): Page;
  /** The way of one window or device, for whatever stands at its other end. */
  gate(viewer: Receiver, send?: (event: SourceEvent) => void): Gate;
  ask<C extends Command>(name: C, params: Params<C>, viewer?: Receiver): Promise<Result<C>>;
  /** The code it was refused with. */
  refusal<C extends Command>(name: C, params: Params<C>, viewer?: Receiver): Promise<string>;
  send(key: string, text: string, more?: Partial<Params<'send'>>, viewer?: Receiver): Promise<Result<'send'>>;
  /** As a crash leaves it: nothing is written and nothing is heard afterwards. */
  crash(): void;
}

export const SHELF: HubOptions['shelf'] = {
  desk: () => ({ path: () => undefined, put: () => undefined, prs: () => [], mentions: () => ({ files: [], prs: [] }) }),
  carried: () => undefined,
  shown: (_key, _device, { mime, name }) => ({ name, image: mime.startsWith('image/') }),
  owner: () => undefined,
  read: () => Promise.reject(new Refused({ say: 'file.gone' })),
  show: () => Promise.reject(new Refused({ say: 'file.gone' })),
  take: () => ({ have: 0 }),
  load: async (_device, file) => {
    if ('upload' in file && file.upload === 'gone') throw new Refused({ say: 'error.uploadGone' });
    return { name: file.name, mime: file.mime, data: new Uint8Array(1) };
  },
};
/** As a disk answers that has a fault. */
export const broken = () => Promise.reject(Object.assign(new Error('Something private'), { code: 'EIO' }));

const LINK: LinkSide = { host: () => ({ devices: [] }), cameFrom: () => [], ask: () => undefined, waiting: () => [] };

const open: FakeHub[] = [];
afterEach(() => {
  for (const one of open.splice(0)) one.crash();
});

export const nonce = (text: string): string => `nonce-${text.replace(/[^a-z0-9]/gi, '-')}`.padEnd(20, '-');

export async function startHub(backends: Backend[], more: Partial<HubOptions> & { home?: string; waits?: false } = {}): Promise<FakeHub> {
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
  const known = new Set<Receiver>([OWNER, PHONE]);
  const gateOf = (viewer: Receiver, send: (event: SourceEvent) => void = () => {}): Gate => {
    if (!known.has(viewer)) devices.set(viewer.id, viewer);
    known.add(viewer);
    return new Gate({ hub, link: LINK, who: () => devices.get(viewer.id), send });
  };
  /** As the way of a device carries it: an answer, and never an error. */
  const ask = async <C extends Command>(name: C, params: Params<C>, viewer: Receiver = OWNER): Promise<Result<C>> => {
    const answer = await gateOf(viewer).request(name, params);
    if (!answer.ok) throw new Refused(answer.error as Say);
    return answer.json as Result<C>;
  };
  const started = hub.start();
  if (waits !== false) await started;
  const fake: FakeHub = {
    hub, home, state, receipts, queue, devices, logged,
    gate: gateOf,
    page: (viewer = OWNER) => {
      const page = new Page();
      page.gate = gateOf(viewer, (event) => page.events.push(structuredClone(event)));
      page.gate.front(true);
      page.gate.open();
      return page;
    },
    ask,
    refusal: async (name, params, viewer = OWNER) => {
      try {
        return `answered ${JSON.stringify(await ask(name, params, viewer))}`;
      } catch (error) {
        return error instanceof Refused ? error.why.say : `failed with ${String(error)}`;
      }
    },
    send: (key, text, params = {}, viewer = OWNER) => ask('send', { key, text, nonce: nonce(text), ...params }, viewer),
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
