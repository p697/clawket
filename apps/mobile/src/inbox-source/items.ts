import { sessionActivityAt, type AgentDescriptor, type BackendKind, type SessionDescriptor } from '@clawket/agent-protocol';
import {
  formatPreviewLine,
  innerKey,
  itemKey,
  levelOf,
  scopedId,
  standOf,
  type Access,
  type Ask,
  type Item,
  type ItemAction,
  type Level,
  type Place,
  type Text,
  type Via,
} from '@clawket/inbox';

import { isInboxChat, isPrimaryChat, sessionTitle, takesMessage } from '../chat/inbox-rows';
import { inboxWorking, requestKind } from '../chat/inbox-status';
import type { RosterConnectionGroup } from '../connection';
import { resolveCronRunSessionKey } from '../connection/adapters/cron-run-content';
import type { PutMarks } from '../services/inbox-marks';
import type { AgentRosterPreferences } from '../services/session-preferences';
import { formatChannelName } from '../utils/chat-message';
import { hasAssistants } from './ids';

/** How a conversation stands, by its last complete reply. */
export interface Verdict {
  /** It speaks for the row while the row's time is not past this. Newer activity needs a newer verdict. */
  until: number;
  state: 'ask' | 'stuck' | 'done';
  line: Text;
}

/** What a source knows of one connection. Conversations go by their session key. */
export interface ListInputs {
  source: string;
  agent: BackendKind;
  group?: RosterConnectionGroup;
  /** The connection is up, so the list is as the computer has it. A saved one only names conversations. */
  current: boolean;
  /** What its backend can ask for, and whether a conversation of its own program can only go on in a copy. */
  support: { questions: boolean; approvals: boolean; branches: boolean };
  /** What the seat offers. A row that offers less says so. */
  may: readonly ItemAction[];
  /** By assistant. */
  pins: ReadonlyMap<string, AgentRosterPreferences>;
  put: PutMarks;
  since: number;
  access: Access;
  /** Under the conversation that shows them, which is not always the one that asked. */
  asks: ReadonlyMap<string, readonly Ask[]>;
  /** Runs known from events, with what they are doing. */
  runs: ReadonlyMap<string, Text | undefined>;
  /** When a run was last seen to end. A list that is older still calls it active. */
  ended: ReadonlyMap<string, number>;
  failed: ReadonlyMap<string, Verdict>;
  verdicts: ReadonlyMap<string, Verdict>;
  /** The newest message seen here, for a backend whose list tells no time. */
  saidAt: ReadonlyMap<string, number>;
  queued: (session: string) => number;
}

/** Everything one row comes from, flat, so that an unchanged row is recognized without deriving it again. */
interface RowFacts {
  source: string;
  agent: BackendKind;
  session: string;
  title: Text;
  at: number;
  preview?: string;
  placeKind: Place['kind'];
  placeId?: string;
  placeName?: string;
  main: boolean;
  job: boolean;
  channel?: string;
  /** Many people write there, so only a request makes it the user's turn. */
  shared: boolean;
  current: boolean;
  pinned: boolean;
  unread: boolean;
  running: boolean;
  doing?: Text;
  /** The program that holds the conversation. */
  heldBy?: string;
  asking?: 'input' | 'approval';
  /** That program has the question. Nobody can answer it here. */
  askedThere: boolean;
  ask?: Ask;
  failed?: Verdict;
  verdict?: Verdict;
  put?: number;
  since: number;
  queued: number;
  /** Absent: the same as its seat. Joined, to be compared as one value. */
  may?: string;
  access: Access;
}

const CHANNEL_PHRASES: Readonly<Record<string, Text>> = {
  feishu: { say: 'name.channel.feishu' },
  lark: { say: 'name.channel.feishu' },
  wechat: { say: 'name.channel.wechat' },
  weixin: { say: 'name.channel.wechat' },
};

function viaOf(channel: string | undefined): Via | undefined {
  const id = channel?.trim().toLowerCase();
  if (!id) return undefined;
  return { id, name: Object.hasOwn(CHANNEL_PHRASES, id) ? CHANNEL_PHRASES[id]! : formatChannelName(id) };
}

/** A verdict speaks for the row until something newer happens. */
const newest = (known: Verdict | undefined, at: number): Verdict | undefined => (known && at <= known.until ? known : undefined);

function doingOf({ askedThere, doing, heldBy, running }: RowFacts): Text | undefined {
  if (askedThere) return { say: 'doing.askingInApp', with: { app: heldBy! } };
  if (!running) return undefined;
  return doing ?? (heldBy ? { say: 'doing.inApp', with: { app: heldBy } } : { say: 'doing.thinking' });
}

/** What a saved row says of its Agent is long over, so it only names a conversation. */
function standing(row: RowFacts): ReturnType<typeof standOf> {
  const { ask, asking, at, current, job, put = Number.NEGATIVE_INFINITY, running, shared, since, unread } = row;
  const doing = doingOf(row);
  return standOf({
    at,
    preview: formatPreviewLine(row.preview),
    since,
    put,
    read: !unread,
    ...(job || shared ? { quiet: true as const } : {}),
    ...(current ? {
      ask,
      asking: asking && (asking === 'input' ? { state: 'ask', line: { say: 'state.ask' } } : { state: 'allow', line: { say: 'state.allow' } }),
      failed: running ? undefined : newest(row.failed, at),
      running: doing ? { line: doing } : undefined,
      verdict: newest(row.verdict, at),
    } : {}),
  });
}

function placeOf({ placeKind, placeId, placeName }: RowFacts): Place {
  return placeKind === 'none' ? { kind: 'none' } : { kind: placeKind, id: placeId!, name: placeName! };
}

/** Rules of access name an item as the page does. */
export function levelIn(access: Access, source: string, item: Item): Level {
  const { key, place } = item;
  return levelOf(access, {
    ...item,
    key: itemKey(source, key),
    ...(place.kind === 'none' ? {} : { place: { ...place, id: scopedId(source, place.id) } }),
  });
}

function deriveItem(row: RowFacts): Item {
  const { agent, at, job, main, session, source } = row;
  const place = placeOf(row);
  const item: Item = {
    key: innerKey(agent, session),
    agent,
    title: row.title,
    place,
    at,
    pinned: row.pinned,
    unread: false,
    state: 'idle',
    line: '',
    mine: false,
    ...(main ? { main: true as const } : {}),
    ...(job ? { job: true as const } : {}),
  };
  // Only title and time leave the shell. The page needs the assistant to come to the same level.
  if (levelIn(row.access, source, item) === 'locked') return place.kind === 'project' ? { ...item, place: { kind: 'none' } } : item;

  const via = viaOf(row.channel);
  return {
    ...item,
    ...standing(row),
    ...(via ? { via } : {}),
    ...(row.queued ? { queued: row.queued } : {}),
    ...(row.may === undefined ? {} : { may: row.may ? row.may.split(' ') as ItemAction[] : [] }),
  };
}

/** Its work and its requests show in the conversation that started it. */
export const isSubAgent = ({ kind, subAgent }: Pick<SessionDescriptor, 'kind' | 'subAgent'>): boolean =>
  subAgent === true || kind === 'subagent';

/**
 * `job`: many conversations are one row, and nobody could point at the one that would go. `main`: its row has the
 * name of the assistant. `busy`: a coding Agent refuses these while it works. `open`: messages go there, and so
 * do the settings they are answered with.
 */
function mayOf(
  { allowedActions, project, source }: SessionDescriptor,
  offered: readonly ItemAction[],
  { busy, job, main, open }: { busy: boolean; job: boolean; main: boolean; open: boolean },
): string | undefined {
  if (job) return offered.length ? '' : undefined;
  const allowed: Partial<Record<ItemAction, boolean>> = {
    rename: allowedActions.rename && !main,
    archive: allowedActions.archive === true && !busy,
    remove: allowedActions.delete && !busy,
    reset: allowedActions.reset && !busy,
    model: open,
    copy: (source === 'native' || !open) && project?.available !== false,
  };
  const may = offered.filter((action) => allowed[action] !== false);
  return may.length === offered.length ? undefined : may.join(' ');
}

function titleOf(agent: AgentDescriptor, session: SessionDescriptor, main: boolean, job: boolean): Text {
  if (main) return agent.name;
  const title = sessionTitle(session)?.trim();
  if (title && title !== session.key) return title;
  return { say: job ? 'name.job' : 'name.untitled' };
}

/** The rows of one Agent list, one for each conversation a person can open. */
class Rows {
  readonly facts: RowFacts[] = [];
  private readonly jobs = new Map<string, RowFacts>();

  constructor(private readonly inputs: ListInputs) {
    const { group } = inputs;
    if (!group) return;
    for (const { agent, sessions, unreadSessionKeys } of group.agents) {
      const unread = new Set(inputs.current ? unreadSessionKeys : []);
      const seen = new Set<string>();
      for (const session of sessions) {
        if (seen.has(session.key) || isSubAgent(session)) continue;
        seen.add(session.key);
        if (session.kind === 'cron') this.addJob(agent, session);
        else if (isInboxChat(group.connection.id, agent, session)) this.facts.push(this.read(agent, session, unread.has(session.key)));
      }
      // An assistant is there before anyone has written to it.
      if (hasAssistants(inputs.agent) && agent.mainSessionKey && isPrimaryChat(agent, agent.mainSessionKey) && !seen.has(agent.mainSessionKey)) {
        this.facts.push(this.read(agent, emptyMain(agent), false));
      }
    }
    this.facts.push(...this.jobs.values());
  }

  private read(agent: AgentDescriptor, session: SessionDescriptor, unread: boolean, job = false): RowFacts {
    const { access, asks, current, failed, may, pins, put, runs, saidAt, since, source, support, verdicts } = this.inputs;
    const { key, project } = session;
    const person = hasAssistants(this.inputs.agent);
    const main = person && isPrimaryChat(agent, key);
    const open = takesMessage(session, support.branches);
    const waiting = asks.get(key);
    const asking = requestKind(session.attention);
    const heldBy = open ? undefined : session.continuationHolderApp;
    const running = current && this.isRunning(session);
    const actions = mayOf(session, may, { busy: running && !person, job, main, open });
    const pinned = pins.get(agent.agentId);
    return {
      source,
      agent: this.inputs.agent,
      session: key,
      title: titleOf(agent, session, main, job),
      at: sessionActivityAt(session) ?? saidAt.get(key) ?? 0,
      preview: session.preview,
      ...(person
        ? { placeKind: 'person', placeId: agent.agentId, placeName: agent.name }
        : project
          ? { placeKind: 'project', placeId: project.id, placeName: project.name }
          : { placeKind: 'none' }),
      main,
      job,
      channel: !main && !job && ['channel', 'direct', 'group'].includes(session.kind) ? session.channel : undefined,
      shared: session.kind === 'channel' || session.kind === 'group',
      current,
      pinned: main
        ? pinned?.agentPinned === true
        : session.allowedActions.pin && pinned?.pinnedSessionKeys.includes(key) === true,
      unread,
      running,
      doing: runs.get(key),
      heldBy,
      asking: open && ((asking === 'input' && support.questions) || (asking === 'approval' && support.approvals)) ? asking : undefined,
      askedThere: asking !== undefined && !!heldBy,
      ask: waiting?.find(({ type }) => type === 'question') ?? waiting?.[0],
      // Only the list of jobs says that one failed, and nobody is asked by its report.
      ...(job ? {} : { failed: failed.get(key), verdict: verdicts.get(key) }),
      put: Object.hasOwn(put, key) ? put[key] : undefined,
      since,
      queued: this.inputs.queued(key),
      ...(actions === undefined ? {} : { may: actions }),
      access,
    };
  }

  private isRunning({ key, hasActiveRun, attention }: SessionDescriptor): boolean {
    const { ended, group, runs } = this.inputs;
    const listed = hasActiveRun && (ended.get(key) ?? 0) < group!.syncedAt;
    return inboxWorking(attention, listed, runs.has(key));
  }

  /** Every run of a schedule has a conversation of its own. They are one row, under the key that stays. */
  private addJob(agent: AgentDescriptor, session: SessionDescriptor): void {
    const key = resolveCronRunSessionKey(session.key) ?? session.key;
    const run = { ...this.read(agent, { ...session, key }, false, true), running: this.inputs.current && this.isRunning(session) };
    const job = this.jobs.get(key);
    if (!job) {
      this.jobs.set(key, run);
      return;
    }
    const newer = run.at > job.at ? run : job;
    const named = typeof job.title === 'string' ? job : run;
    this.jobs.set(key, { ...newer, title: named.title, running: run.running || job.running });
  }
}

const emptyMain = (agent: AgentDescriptor): SessionDescriptor => ({
  connectionId: agent.connectionId,
  agentId: agent.agentId,
  key: agent.mainSessionKey,
  kind: 'main',
  title: agent.name,
  updatedAt: null,
  hasActiveRun: false,
  allowedActions: { rename: false, reset: false, delete: false, pin: false },
});

function same(a: RowFacts, b: RowFacts): boolean {
  const keys = Object.keys(b) as (keyof RowFacts)[];
  return keys.length === Object.keys(a).length && keys.every((key) => (
    Object.is(a[key], b[key]) || (key === 'title' || key === 'doing') && JSON.stringify(a[key]) === JSON.stringify(b[key])
  ));
}

/** Keeps the rows of one connection. Only a row whose facts changed is derived again. */
export class ItemTable {
  private rows = new Map<string, { facts: RowFacts; item: Item }>();

  /** An unchanged row is the same object as before. */
  read(inputs: ListInputs): Map<string, Item> {
    const rows = new Map<string, { facts: RowFacts; item: Item }>();
    const items = new Map<string, Item>();
    for (const facts of new Rows(inputs).facts) {
      const before = this.rows.get(facts.session);
      const row = before && same(before.facts, facts) ? before : { facts, item: deriveItem(facts) };
      rows.set(facts.session, row);
      items.set(row.item.key, row.item);
    }
    this.rows = rows;
    return items;
  }

  /** By conversation, as they were read last. */
  all(): [string, Item][] {
    return [...this.rows].map(([session, { item }]) => [session, item]);
  }

  /** As it was read last. */
  get(session: string): { item: Item; running: boolean } | undefined {
    const row = this.rows.get(session);
    return row && { item: row.item, running: row.facts.running };
  }
}
