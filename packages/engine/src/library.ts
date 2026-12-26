import { Refused, type Params, type Result } from '@clawket/inbox';
import type { Accepted } from './accepted';
import { targetOf, type List } from './list';
import type { Pages } from './pages';
import { inTime } from './patience';
import { may, type Receiver } from './permissions';
import type { Routes } from './route';
import type { Queue } from './store/queue';
import { uncertain } from './store/receipts';
import type { State } from './store/state';

type Edit = 'archive' | 'remove' | 'reset';
type Parts = {
  state: State; list: List; pages: Pages; routes: Routes; queue: Queue; accepted: Accepted;
  device(id: string): Receiver | undefined;
  sending(key: string): boolean;
  changed(key: string): void;
};

const unsupported = () => new Refused({ say: 'error.unsupported' });
const busy = () => new Refused({ say: 'error.finishFirst' });

/** Archive and remove belong to the engine. Neither changes an Agent's files. */
export class Library {
  constructor(private readonly parts: Parts) {}

  private editable(viewer: Receiver, key: string, action: Edit) {
    const { list, routes, device, queue, sending, accepted } = this.parts;
    const now = device(viewer.id);
    if (!now) throw new Refused({ say: 'route.gone' });
    const found = list.open(now, key);
    if (!may(now, action, targetOf(found))) throw new Refused({ say: 'error.viewOnly' });
    const item = list.item(key);
    const { row, lane: { backend } } = found;
    if (!item || !item.may?.includes(action)) throw unsupported();
    if (row.running || row.asking || item.state === 'run' || routes.isTaken(key) || sending(key)) throw busy();
    // A waiting reply can turn into a new run, even on a device that is no longer looking.
    if (queue.of(key).length || queue.unsure(key).length || accepted.isWaiting(key)) throw busy();
    if (action === 'reset' && (!backend.seat.may.includes(action) || backend.seat.state !== 'ready')) throw unsupported();
    return { ...found, item };
  }

  archive(viewer: Receiver, { key, on }: Params<'archive'>): Result<'archive'> {
    if (typeof on !== 'boolean') throw unsupported();
    const { item } = this.editable(viewer, key, 'archive');
    const { state, list } = this.parts;
    const { archived, put } = state.now;
    state.set({
      archived: [...archived.filter(one => one !== key), ...(on ? [key] : [])],
      ...(on && item.mine && { put: { ...put, [key]: item.at } }),
    });
    list.publish(key);
    return {};
  }

  remove(viewer: Receiver, { key }: Params<'remove'>): Result<'remove'> {
    const { item } = this.editable(viewer, key, 'remove');
    const { state, list, pages } = this.parts;
    const { archived, pins, removed, read: { [key]: _read, ...read }, put: { [key]: _put, ...put } } = state.now;
    state.set({
      archived: archived.filter(one => one !== key), pins: pins.filter(one => one !== key), read, put,
      removed: { ...removed, [key]: item.at },
    });
    state.forgive(key);
    pages.forget(key);
    list.verdicts.tell(key, undefined);
    list.publish(key);
    return {};
  }

  async reset(viewer: Receiver, { key }: Params<'reset'>): Promise<Result<'reset'>> {
    const { lane: { backend }, session, row } = this.editable(viewer, key, 'reset');
    if (!backend.reset || row.holding.holder) throw unsupported();
    const { routes, state, pages, list, changed } = this.parts;
    routes.busy.add(key);
    const release = () => {
      routes.busy.delete(key);
      changed(key);
    };
    try {
      const work = backend.reset(session).then(() => {
        state.forgive(key);
        pages.forget(key);
        list.verdicts.tell(key, undefined);
      }).finally(release);
      await inTime(30_000, work);
    } catch (error) {
      throw error instanceof Refused ? error : uncertain();
    }
    return {};
  }
}
