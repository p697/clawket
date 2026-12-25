import {
  agentFace, Refused, type AgentId, type Item, type ItemAction, type Params, type Project, type Quota, type Result, type Say,
} from '@clawket/inbox';
import type { Audience } from './audience';
import type { Backend } from './backend';
import type { Found, List } from './list';
import { inTime } from './patience';
import type { Routes } from './route';
import type { Runs } from './runs';
import type { Viewer } from './scope';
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
  private readonly quotaAt = new Map<AgentId, number>();
  private readonly checkedAt = new Map<AgentId, number>();

  constructor(private readonly parts: SettingsParts) {}

  private backend(viewer: Viewer, agent: AgentId): Backend {
    const backend = this.parts.audience.backendsOf(viewer).find((known) => known.agent === agent);
    if (!backend) throw unsupported();
    return backend;
  }

  projects(viewer: Viewer, agent: AgentId): Project[] {
    this.backend(viewer, agent);
    return this.parts.list.projects(viewer, agent).map(({ root: _, ...project }) => project);
  }

  /** The conversation or the project that a question about an Agent is asked for. */
  private at(viewer: Viewer, { agent, key, project }: { agent: AgentId; key?: string; project?: string }): { session?: string; folder?: string } {
    if (key !== undefined) {
      const { lane, row, session } = this.parts.list.open(viewer, key);
      if (lane.backend.agent !== agent) throw unsupported();
      return { session, ...(row.folder ? { folder: row.folder } : {}) };
    }
    if (project === undefined) return {};
    const root = this.parts.list.projects(viewer, agent).find(({ id }) => id === project)?.root;
    if (!root) throw new Refused({ say: 'error.projectGone' });
    return { folder: root };
  }

  async models(viewer: Viewer, params: Params<'models'>): Promise<Result<'models'>> {
    const backend = this.backend(viewer, params.agent);
    if (!backend.models) throw unsupported();
    return inTime(LIMIT, backend.models(this.at(viewer, params), params.open === true));
  }

  async skills(viewer: Viewer, params: Params<'skills'>): Promise<Result<'skills'>> {
    const backend = this.backend(viewer, params.agent);
    return backend.skills ? inTime(LIMIT, backend.skills(this.at(viewer, params))) : [];
  }

  async check(viewer: Viewer, { agent }: Params<'check'>): Promise<Result<'check'>> {
    const backend = this.backend(viewer, agent);
    if (backend.check && Date.now() - (this.checkedAt.get(agent) ?? 0) >= CHECK_EVERY) {
      this.checkedAt.set(agent, Date.now());
      await change(backend.check());
    }
    this.parts.audience.hostChanged();
    return {};
  }

  /** An Agent that must not be asked has no `quota`. */
  async quota(viewer: Viewer): Promise<Result<'quota'>> {
    const { audience, failed, keepQuota } = this.parts;
    await Promise.all(audience.backendsOf(viewer).map(async (backend) => {
      const { agent, seat } = backend;
      if (!backend.quota || seat.state !== 'ready' || Date.now() - (this.quotaAt.get(agent) ?? 0) < QUOTA_EVERY) return;
      this.quotaAt.set(agent, Date.now());
      await inTime(QUOTA_LIMIT, backend.quota()).then((quota) => keepQuota(agent, quota), (error) => failed(agent, error));
    }));
    return {};
  }

  private can({ lane, row }: Found, action: ItemAction): boolean {
    return (row.may ?? lane.backend.seat.may).includes(action);
  }

  async model(viewer: Viewer, { key, level, model, speed }: Params<'model'>): Promise<Result<'model'>> {
    const { list, routes, runs } = this.parts;
    const found = list.open(viewer, key);
    const { lane: { backend }, row, session } = found;
    const { agent, seat } = backend;
    if (seat.models === 'shared') throw new Refused({ say: 'error.oneModel', with: { agent: agentFace(agent).name } } as Say);
    if (!backend.choose || !backend.models || !this.can(found, 'model')) throw unsupported();
    const run = runs.get(key);
    if (run && !run.there) throw new Refused({ say: 'error.modelBusy' });
    const route = routes.of(viewer, found);
    if (row.holding.holder) throw new Refused({ say: 'error.modelLocked' });
    if (route.how === 'no') throw new Refused(route.why as Say);
    if (route.how === 'wait' || run) throw new Refused({ say: 'error.modelBusy' });
    await change(backend.choose(session, {
      ...(model === undefined ? {} : { model }), ...(level === undefined ? {} : { level }), ...(speed === undefined ? {} : { speed }),
    }));
    return change(backend.models({ session, ...(row.folder ? { folder: row.folder } : {}) }, false));
  }

  async permissions(viewer: Viewer, { key, mode }: Params<'permissions'>): Promise<Result<'permissions'>> {
    const { lane: { backend }, session } = this.parts.list.open(viewer, key);
    if (!backend.permissions) throw unsupported();
    return change(backend.permissions(session, mode));
  }

  async rename(viewer: Viewer, { key, title }: Params<'rename'>): Promise<Result<'rename'>> {
    const found = this.parts.list.open(viewer, key);
    const { backend } = found.lane;
    const name = typeof title === 'string' ? title.trim() : '';
    if (!name) throw new Refused({ say: 'error.empty' });
    if (!backend.rename || !this.can(found, 'rename')) throw new Refused({ say: 'error.renameUnsupported' });
    await change(backend.rename(found.session, name));
    this.parts.refresh(backend.agent);
    return {};
  }

  async official(viewer: Viewer, { key }: Params<'official'>): Promise<Result<'official'>> {
    const { list, routes, runs } = this.parts;
    const { lane: { backend }, session } = list.open(viewer, key);
    const run = runs.get(key);
    if (routes.busy.has(key) || (run && !run.there)) throw new Refused({ say: 'error.finishFirst' });
    if (!backend.official) throw new Refused({ say: 'error.noLink', with: { app: agentFace(backend.agent).name } } as Say);
    return change(backend.official(session));
  }

  mark(viewer: Viewer, { at, key, what }: Params<'mark'>): Result<'mark'> {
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
