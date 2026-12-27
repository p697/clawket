import {
  agentFace, Refused, type AgentId, type Item, type ItemAction, type Params, type Project, type Quota, type Result, type Say,
} from '@clawket/inbox';
import type { Audience } from './audience';
import type { Backend } from './backend';
import { targetOf, type Found, type List } from './list';
import { inTime } from './patience';
import { covers, may, type Receiver } from './permissions';
import type { Routes } from './route';
import type { Runs } from './runs';
import type { State } from './store/state';
import { uncertain } from './store/receipts';

const LIMIT = 30_000;
const QUOTA_LIMIT = 15_000;
const QUOTA_EVERY = 60_000;
/** The contract, section 13: some accounts suffer from every contact. */
const CHECK_EVERY = 5 * 60_000;
const DAY = 86_400_000;

interface SettingsParts {
  list: List;
  runs: Runs;
  routes: Routes;
  state: State;
  audience: Audience;
  device(id: string): Receiver | undefined;
  refresh(agent: AgentId): void;
  keepQuota(agent: AgentId, quota: Quota[]): void;
  failed(agent: AgentId, error: unknown): void;
}

const unsupported = (): Refused => new Refused({ say: 'error.unsupported' });
/** For an error that is no refusal the page reads the state again. */
const change = async <T>(work: Promise<T>): Promise<T> => {
  try {
    return await inTime(LIMIT, work);
  } catch (error) {
    throw error instanceof Refused ? error : uncertain();
  }
};

/** What can be set for a conversation, an Agent or the inbox, and what a page needs to offer it. */
export class Settings {
  private readonly changing = new Set<string>();
  private readonly quotaAt = new Map<AgentId, number>();
  private readonly checkedAt = new Map<AgentId, number>();

  constructor(private readonly parts: SettingsParts) {}

  private backend(agent: AgentId): Backend {
    const backend = this.parts.audience.shown().find((known) => known.agent === agent);
    if (!backend) throw unsupported();
    return backend;
  }

  projects(viewer: Receiver, agent: AgentId): Project[] {
    this.backend(agent);
    return this.parts.list.projects(viewer, agent).map(({ root: _, ...project }) => project);
  }

  /** The conversation or the project that a question about an Agent is asked for. */
  private at(viewer: Receiver, { agent, key, project }: { agent: AgentId; key?: string; project?: string }): { session?: string; folder?: string } {
    if (key !== undefined) {
      const { lane, row, session } = this.parts.list.open(viewer, key);
      if (lane.backend.agent !== agent) throw unsupported();
      return { session, ...(row.folder ? { folder: row.folder } : {}) };
    }
    return project === undefined ? {} : { folder: this.parts.list.folder(viewer, agent, project) };
  }

  async models(viewer: Receiver, params: Params<'models'>): Promise<Result<'models'>> {
    const backend = this.backend(params.agent);
    if (!backend.models) throw unsupported();
    return inTime(LIMIT, backend.models(this.at(viewer, params), params.open === true));
  }

  async skills(viewer: Receiver, params: Params<'skills'>): Promise<Result<'skills'>> {
    const backend = this.backend(params.agent);
    return backend.skills ? inTime(LIMIT, backend.skills(this.at(viewer, params))) : [];
  }

  async check({ agent }: Params<'check'>): Promise<Result<'check'>> {
    const backend = this.backend(agent);
    if (backend.check && Date.now() - (this.checkedAt.get(agent) ?? 0) >= CHECK_EVERY) {
      this.checkedAt.set(agent, Date.now());
      await change(backend.check());
    }
    this.parts.audience.hostChanged();
    return {};
  }

  /** An Agent that must not be asked has no `quota`. */
  async quota(viewer: Receiver): Promise<Result<'quota'>> {
    const { audience, failed, keepQuota } = this.parts;
    await Promise.all(audience.shown().map(async (backend) => {
      const { agent, seat } = backend;
      if (!covers(viewer.scope, { agent, any: true })) return;
      if (!backend.quota || seat.state !== 'ready' || Date.now() - (this.quotaAt.get(agent) ?? 0) < QUOTA_EVERY) return;
      this.quotaAt.set(agent, Date.now());
      await inTime(QUOTA_LIMIT, backend.quota()).then((quota) => keepQuota(agent, quota), (error) => failed(agent, error));
    }));
    return {};
  }

  private can({ lane, row }: Found, action: ItemAction): boolean {
    return (row.may ?? lane.backend.seat.may).includes(action);
  }

  async model(viewer: Receiver, { key, level, model, speed }: Params<'model'>): Promise<Result<'model'>> {
    const { list, routes, runs } = this.parts;
    const found = list.open(viewer, key);
    const { lane: { backend }, row, session } = found;
    const { agent, seat } = backend;
    if (seat.models === 'shared') throw new Refused({ say: 'error.oneModel', with: { agent: agentFace(agent).name } } as Say);
    if (!backend.choose || !backend.models || !this.can(found, 'model')) throw unsupported();
    const run = runs.get(key);
    if (run && !run.there) throw new Refused({ say: 'error.modelBusy' });
    const route = routes.of(found);
    if (row.holding.holder) throw new Refused({ say: 'error.modelLocked' });
    if (route.how === 'no') throw new Refused(route.why as Say);
    if (route.how === 'wait' || run) throw new Refused({ say: 'error.modelBusy' });
    await change(backend.choose(session, {
      ...(model === undefined ? {} : { model }), ...(level === undefined ? {} : { level }), ...(speed === undefined ? {} : { speed }),
    }));
    return change(backend.models({ session, ...(row.folder ? { folder: row.folder } : {}) }, false));
  }

  async permissions(viewer: Receiver, { key, mode }: Params<'permissions'>): Promise<Result<'permissions'>> {
    const { list, routes, runs, device } = this.parts;
    const check = () => {
      const current = device(viewer.id);
      if (!current) throw new Refused({ say: 'route.gone' });
      const found = list.open(current, key);
      if (!may(current, 'permissions', targetOf(found))) throw new Refused({ say: 'error.viewOnly' });
      const { lane: { backend }, row } = found;
      if (!backend.seat.modes || row.archived) throw unsupported();
      if (row.holding.holder) throw new Refused({ say: 'error.modelLocked' });
      if (row.running || runs.get(key) || routes.isTaken(key)) throw new Refused({ say: 'error.modelBusy' });
      const route = routes.of(found, { ...row.holding, unconfirmed: undefined });
      if (route.how === 'no') throw new Refused(route.why as Say);
      return found;
    };
    const { lane: { backend }, session, row } = check();
    if (!backend.permissions) throw unsupported();
    if (this.changing.has(key)) throw new Refused({ say: 'error.modelBusy' });
    if (mode === undefined) return change(backend.permissions(session));
    const until = Date.now() + LIMIT;
    const beforeWrite = () => {
      if (Date.now() >= until) throw new Refused({ say: 'error.noAnswer' });
      if (check().row.folder !== row.folder) throw new Refused({ say: 'route.gone' });
    };
    this.changing.add(key);
    return change(backend.permissions(session, mode, beforeWrite).finally(() => this.changing.delete(key)));
  }

  async rename(viewer: Receiver, { key, title }: Params<'rename'>): Promise<Result<'rename'>> {
    const found = this.parts.list.open(viewer, key);
    const { backend } = found.lane;
    const name = typeof title === 'string' ? title.trim() : '';
    if (!name) throw new Refused({ say: 'error.empty' });
    if (!backend.rename || !this.can(found, 'rename')) throw new Refused({ say: 'error.renameUnsupported' });
    await change(backend.rename(found.session, name));
    this.parts.refresh(backend.agent);
    return {};
  }

  async official(viewer: Receiver, { key }: Params<'official'>): Promise<Result<'official'>> {
    const { list, routes, runs } = this.parts;
    const { lane: { backend }, session } = list.open(viewer, key);
    const run = runs.get(key);
    if (routes.busy.has(key) || (run && !run.there)) throw new Refused({ say: 'error.finishFirst' });
    if (!backend.official) throw new Refused({ say: 'error.noLink', with: { app: agentFace(backend.agent).name } } as Say);
    return change(backend.official(session));
  }

  mark(viewer: Receiver, { at, key, what }: Params<'mark'>): Result<'mark'> {
    const { list, state } = this.parts;
    list.open(viewer, key);
    const item: Item | undefined = list.item(key);
    const { pins, put, read } = state.now;
    // Never later than what the page has seen, and never later than what there is.
    const time = Math.min(Number(at) || 0, item?.at ?? 0);
    const seen = { ...read, [key]: Math.max(read[key] ?? 0, time) };
    const { [key]: _, ...others } = put;
    if (what === 'read') state.set({ read: seen });
    else if (what === 'put') state.set({ read: seen, put: { ...put, [key]: time } });
    else if (what === 'back') state.set({ put: others });
    else if (what === 'pin' || what === 'unpin') state.set({ pins: [...pins.filter((pin) => pin !== key), ...(what === 'pin' ? [key] : [])] });
    else throw unsupported();
    list.publish(key);
    return {};
  }

  setup({ days, hide, onboarded }: Params<'setup'>): void {
    const { list, state } = this.parts;
    state.set({
      ...(days === undefined ? {} : { since: Date.now() - days * DAY }),
      ...(onboarded ? { onboarded } : {}),
      ...(hide ? { hidden: hide } : {}),
    });
    list.publish();
    for (const { agent } of this.parts.audience.shown()) this.parts.refresh(agent);
  }
}
