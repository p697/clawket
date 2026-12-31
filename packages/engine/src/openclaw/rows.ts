import {
  inferOpenClawAgentId, isOpenClawSubAgent, isSilentReplyText, resolveCronRunSessionKey, resolveOpenClawActivityAt, viaOf,
  type ItemAction, type Member, type OpenClawSessionMapOptions, type Via,
} from '@clawket/inbox';
import type { Row } from '../backend';
import type { Json } from '../store/files';
import { json, list, text } from './read';

/** The assistants of a Gateway, and what it calls the standing conversation of each. */
export interface Roster {
  members: Member[];
  usual: string;
  mainKey: string;
}

/** Pictures are left out: a `Member` names one by a ref, which only the files of the engine can give. */
export function rosterOf(answer: Json): Roster {
  const usual = text(answer.defaultId) ?? 'main';
  const members = list(answer.agents).map(json).flatMap(({ id, identity, name }) => {
    const known = text(id);
    return known ? [{ id: known, ...(known === usual && { main: true as const }), name: text(json(identity).name) ?? text(name) ?? (known === usual ? 'OpenClaw' : known) }] : [];
  });
  return { members: members.length > 0 ? members : [{ id: usual, name: 'OpenClaw', ...{ main: true as const } }], usual, mainKey: text(answer.mainKey) ?? 'main' };
}

export const mainOf = ({ mainKey }: Roster, person: string): string => `agent:${person}:${mainKey}`;

const isJob = (key: string): boolean => /^agent:[^:]+:cron:/.test(key);
/** What is no conversation: shared state, and the checks that OpenClaw runs by itself. */
const isHidden = ({ key, kind }: Json): boolean =>
  !text(key) || kind === 'global' || kind === 'unknown' || key === 'global' || key === 'unknown' || String(key).endsWith(':heartbeat');

/** The conversation that started this one. */
function parentOf(row: Json, roster: Roster): string | undefined {
  const key = String(row.key);
  if (!isOpenClawSubAgent({ ...row, key })) return undefined;
  const parent = resolveCronRunSessionKey(text(row.spawnedBy) ?? text(row.parentSessionKey));
  return parent && parent !== key ? parent : mainOf(roster, inferOpenClawAgentId(key, roster.usual));
}

/** Not a place outside: Clawket itself, the page of the Gateway, a terminal. */
const INSIDE = new Set(['webchat', 'internal', 'cli', 'gateway', 'node', 'heartbeat', 'cron', 'system', 'unknown', 'none', 'last']);
const PLACE = /^agent:[^:]+:(?:([^:]+):)?(?:[^:]+:)?(direct|dm|group|channel):/;

export const isOutside = (channel: string): boolean => !INSIDE.has(channel);

function roomOf({ displayName, groupChannel, subject }: Json): string | undefined {
  // An older Gateway only has `slack:#general` or `telegram:g-family`.
  return text(groupChannel) ?? text(subject) ?? /^[a-z][\w-]*:(?:g-)?(\D.*)$/.exec(text(displayName) ?? '')?.[1];
}

function outside(row: Json): { via?: Via; shared?: true; room?: string } {
  const [, named, kind] = PLACE.exec(String(row.key)) ?? [];
  const isShared = kind === 'group' || kind === 'channel' || row.kind === 'group' || row.chatType === 'group' || row.chatType === 'channel';
  const channel = [text(row.channel), named, kind && text(row.lastChannel)].find((id) => id && isOutside(id));
  const via = viaOf(channel);
  const room = isShared ? roomOf(row) : undefined;
  return { ...(via ? { via: { ...via, ...(room ? { room } : {}) } } : {}), ...(isShared ? { shared: true, room } : {}) };
}

/** An older Gateway names a conversation without words after its id and the day. */
const isMadeUp = (title: string, { sessionId }: Json): boolean => title.startsWith(String(sessionId ?? '\0').slice(0, 8));

function titleOf(row: Json, room?: string): string | undefined {
  const named = text(row.label) ?? text(row.autoLabel);
  if (named || room) return named ?? room;
  return [row.displayName, row.derivedTitle].map(text).find((title) => title && title !== row.key && !isMadeUp(title, row));
}

const MAY: readonly ItemAction[] = ['rename', 'model', 'reset'];
/** The main conversation is named after its assistant, and a schedule sets the name and the model of its runs itself. */
function mayOf({ key, modelSelectionLocked }: Json, isMain: boolean): { may?: ItemAction[] } {
  const may = isJob(String(key)) ? [] : MAY.filter((action) => !(isMain && action === 'rename') && !(modelSelectionLocked === true && action === 'model'));
  return may.length === MAY.length ? {} : { may };
}

function conversation(row: Json, roster: Roster, clock: OpenClawSessionMapOptions): Row {
  const session = String(row.key);
  const person = inferOpenClawAgentId(session, roster.usual);
  const isMain = session === mainOf(roster, person);
  const parent = parentOf(row, roster);
  const { room, ...place } = isMain || parent ? {} as ReturnType<typeof outside> : outside(row);
  const preview = text(row.lastMessagePreview);
  return {
    session,
    title: isMain ? roster.members.find(({ id }) => id === person)?.name ?? person : titleOf(row, room) ?? { say: 'name.untitled' },
    at: resolveOpenClawActivityAt(row, clock) ?? (Number(row.createdAt) || 0),
    ...(preview && !isSilentReplyText(preview) ? { preview } : {}),
    person,
    ...(isMain ? { main: true, ...([row.channel, row.lastChannel].some((id) => text(id) && isOutside(String(id))) ? { channels: true } : {}) } : {}),
    ...place,
    ...(row.hasActiveRun === true ? { running: true } : {}),
    ...(parent ? { parent } : {}),
    ...(row.archived === true ? { archived: true } : {}),
    // The Gateway puts everything that is written into one line, so nobody ever holds a conversation.
    holding: {},
    ...mayOf(row, isMain),
  };
}

/** One that has just been made. */
export const newRow = (key: string, roster: Roster): Row => conversation({ key, createdAt: Date.now() }, roster, {});

/** A schedule and all its runs, as one row under the key that holds what they wrote. */
function job(rows: Json[], session: string, roster: Roster, clock: OpenClawSessionMapOptions): Row {
  const own = rows.find(({ key }) => key === session) ?? rows[0]!;
  const row = conversation({ ...own, key: session }, roster, clock);
  const { via: _, shared: __, parent: ___, ...rest } = row;
  const title = typeof row.title === 'string' ? row.title.replace(/^(?:Automation|Cron):\s*/i, '').trim() : '';
  return {
    ...rest,
    title: title || { say: 'name.job' },
    at: Math.max(...rows.map((run) => resolveOpenClawActivityAt(run, clock) ?? 0), row.at),
    job: true,
    ...(rows.some(({ hasActiveRun }) => hasActiveRun === true) ? { running: true } : {}),
  };
}

/** What a Gateway lists, as conversations. The main one of each assistant is there before its first message. */
export function rowsOf(listed: readonly Json[], roster: Roster, clock: OpenClawSessionMapOptions): Row[] {
  const jobs = new Map<string, Json[]>();
  const rows = new Map<string, Row>();
  for (const row of listed) {
    if (isHidden(row)) continue;
    const key = String(row.key);
    const stable = resolveCronRunSessionKey(key)!;
    if (isJob(key) && !key.includes(':subagent:')) jobs.set(stable, [...(jobs.get(stable) ?? []), row]);
    else rows.set(key, conversation(row, roster, clock));
  }
  for (const [session, runs] of jobs) rows.set(session, job(runs, session, roster, clock));
  for (const { id } of roster.members) {
    const key = mainOf(roster, id);
    if (!rows.has(key)) rows.set(key, conversation({ key }, roster, clock));
  }
  return [...rows.values()];
}
