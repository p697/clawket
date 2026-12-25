import { agentFace, innerKey, Refused, type Choice, type Params, type Result, type Say } from '@clawket/inbox';
import type { Row } from './backend';
import type { List } from './list';
import { inTime, NoAnswer } from './patience';
import { refusal, type Letter, type Post, type Way } from './post';
import type { Routes } from './route';
import type { Runs } from './runs';
import { sees, seesAgent, type Viewer } from './scope';
import type { Queue } from './store/queue';
import { uncertain, type Id, type Receipts } from './store/receipts';

const CREATE_LIMIT = 120_000;
const STOP_LIMIT = 20_000;
const NONCE = /^[A-Za-z0-9_-]{16,64}$/;

export const idOf = (viewer: Viewer, nonce: unknown): Id => {
  if (typeof nonce !== 'string' || !NONCE.test(nonce)) throw new Refused({ say: 'error.unsupported' });
  return { device: viewer.id, nonce };
};

/** What the page may leave out or get wrong is decided here, before anything is written down. */
function read(viewer: Viewer, nonce: string, { files, skill, text }: Pick<Params<'send'>, 'files' | 'skill' | 'text'>): Letter {
  const words = typeof text === 'string' ? text.trim() : '';
  if (!words && !files?.length) throw new Refused({ say: 'error.empty' });
  return {
    device: viewer.id, by: viewer.name, nonce, text: words, at: Date.now(),
    ...(files?.length ? { files } : {}), ...(skill ? { skill } : {}),
  };
}

/** Which way a message goes that a page has just sent. `Post` sees to it that it overtakes none. */
function wayOf({ agree, as }: Pick<Params<'send'>, 'agree' | 'as'>, { files }: Letter): Way {
  return (route) => {
    switch (route.how) {
      case 'no':
        throw refusal(route);
      case 'handover':
        if (route.cost === 'quit' && agree === 'quit') return 'quit';
        throw refusal(route);
      case 'official':
        return 'official';
      case 'steer':
        return as === 'steer' && !files?.length ? 'steer' : 'wait';
      case 'wait':
        return 'wait';
      default:
        if (as === 'steer') throw new Refused({ say: 'error.justFinished' });
        return 'send';
    }
  };
}

interface SendParts {
  list: List;
  runs: Runs;
  routes: Routes;
  receipts: Receipts;
  queue: Queue;
  post: Post;
  changed(key: string): void;
}

/** The commands that bring an Agent a new message, or stop it. */
export class Send {
  constructor(private readonly parts: SendParts) {}

  async send(viewer: Viewer, params: Params<'send'>): Promise<Result<'send'>> {
    const { post, receipts } = this.parts;
    const { key } = this.parts.list.open(viewer, params.key);
    const id = idOf(viewer, params.nonce);
    const letter = read(viewer, id.nonce, params);
    const was = receipts.get(id)?.state;
    const sent = await receipts.once<Result<'send'>>(id, {
      key,
      work: async (mark) => {
        const wait = () => this.wait(key, letter);
        return { to: (await post.hand(key, viewer, letter, { way: wayOf(params, letter), mark, wait })) ?? 'waiting' };
      },
      answer: (to) => ({ to, ...(to === 'unsure' ? { received: true as const } : {}) }),
      proof: async () => {
        const found = await post.evidence({ key, agent: this.agentOf(key) }, id.nonce);
        return found && { to: found.to };
      },
    });
    if (sent.to === 'unsure' && was !== 'done') this.lose(key, letter);
    return sent;
  }

  private agentOf(key: string): string {
    return this.parts.list.find(key)?.lane.backend.agent ?? '';
  }

  private wait(key: string, letter: Letter, held?: Say): void {
    this.parts.queue.add(key, { ...letter, ...(held ? { held } : {}) });
    this.parts.changed(key);
  }

  /** Nobody can tell whether it arrived. */
  private lose(key: string, letter: Letter): void {
    this.parts.queue.addUnsure(key, letter);
    this.parts.changed(key);
  }

  async create(viewer: Viewer, params: Params<'create'>): Promise<Result<'create'>> {
    const { list, post, receipts } = this.parts;
    const { agent } = params;
    const lane = list.lanes.get(agent);
    if (!lane || !seesAgent(viewer, agent)) throw new Refused({ say: 'error.unsupported' });
    const id = idOf(viewer, params.nonce);
    const letter = read(viewer, id.nonce, params);
    const was = receipts.get(id)?.state;
    let made: string | undefined;
    const sent = await receipts.once<Result<'create'>>(id, {
      work: async (mark) => {
        const { backend } = lane;
        if (this.parts.routes.isClosing) throw new Refused({ say: 'error.offline' });
        if (backend.seat.state !== 'ready') {
          throw new Refused({ say: 'route.offline', with: { agent: agentFace(agent).name, why: backend.seat.note } } as Say);
        }
        const start = { ...this.placeOf(viewer, params), choice: choiceOf(params), nonce: id.nonce };
        mark();
        const row: Row = await inTime(CREATE_LIMIT, backend.create(start));
        const key = made = innerKey(agent, row.session);
        mark(key);
        lane.add(row);
        list.publish(key);
        return this.first(key, viewer, letter, mark);
      },
      answer: (to, key) => ({ ...(key ? { key } : {}), to, ...(to === 'unsure' ? { received: true as const } : {}) }),
      proof: () => post.evidence({ agent }, id.nonce),
    });
    const key = made ?? sent.key;
    if (key && sent.to === 'unsure' && was !== 'done') this.lose(key, letter);
    return sent;
  }

  /** The conversation exists, so a refusal keeps the text there instead of in the page. */
  private async first(key: string, viewer: Viewer, letter: Letter, mark: () => void): Promise<Result<'create'>> {
    try {
      const wait = () => this.wait(key, letter);
      return { key, to: (await this.parts.post.hand(key, viewer, letter, { way: wayOf({}, letter), mark, wait })) ?? 'waiting' };
    } catch (error) {
      if (!(error instanceof Refused) || error.why.say === 'error.uncertain') throw error;
      this.wait(key, letter, error.why);
      return { key, to: 'waiting' };
    }
  }

  /** A folder of a known project or an assistant, within the scope of the device. */
  private placeOf(viewer: Viewer, { agent, from, place }: Params<'create'>): { folder?: string; person?: string; from?: string } {
    const { list } = this.parts;
    const { folders, seat } = list.lanes.get(agent)!.backend;
    const isFor = (folder?: string) => {
      if (!sees(viewer, { agent, folder })) throw new Refused({ say: 'error.projectGone' });
    };
    if (from !== undefined) {
      const { lane, row, session } = list.open(viewer, from);
      const may = row.may ?? seat.may;
      if (lane.backend.agent !== agent || !may.includes('copy')) throw new Refused({ say: 'error.unsupported' });
      return { from: session, ...(row.folder ? { folder: row.folder } : {}), ...(row.person ? { person: row.person } : {}) };
    }
    if (seat.place === 'project' && place !== undefined) {
      const root = list.projects(viewer, agent).find(({ id }) => id === place)?.root;
      if (!root) throw new Refused({ say: 'error.projectGone' });
      return { folder: root };
    }
    isFor(undefined);
    if (seat.place === 'project' && folders) throw new Refused({ say: 'error.projectGone' });
    if (seat.place !== 'person' || place === undefined) return {};
    if (!seat.members?.some(({ id }) => id === place)) throw new Refused({ say: 'error.unsupported' });
    return { person: place };
  }

  /** The user no longer wants what goes on. What waits was written to follow it, so that is held first. */
  async stop(viewer: Viewer, key: string): Promise<void> {
    const { list, post, queue, runs } = this.parts;
    list.open(viewer, key);
    queue.hold(key);
    this.parts.changed(key);
    await post.settled(key);
    const run = runs.get(key);
    const { lane: { backend }, row, session } = list.open(viewer, key);
    if (run && !run.there) return stopRun(() => backend.interrupt(session, run.runId));
    if (!run && !row.running) throw new Refused({ say: 'error.justFinished' });
    const { holder } = row.holding;
    const app = typeof holder === 'object' ? holder.app : agentFace(backend.agent).name;
    throw new Refused({ say: 'error.runsIn', with: { app } });
  }

  /** For a new engine that does not wait, and for an update: ends the runs as a stop of the user does. */
  async interrupt(): Promise<void> {
    const { list, queue, runs } = this.parts;
    await Promise.all(runs.own().map(async ({ key, runId }) => {
      queue.hold(key);
      const found = list.find(key);
      if (found) await stopRun(() => found.lane.backend.interrupt(found.session, runId)).catch(() => {});
    }));
  }
}

async function stopRun(stop: () => Promise<void>): Promise<void> {
  try {
    await inTime(STOP_LIMIT, stop());
  } catch (error) {
    throw error instanceof NoAnswer ? uncertain() : error;
  }
}

const choiceOf = ({ level, model, speed }: Choice): Choice => ({
  ...(model === undefined ? {} : { model }), ...(level === undefined ? {} : { level }), ...(speed === undefined ? {} : { speed }),
});

