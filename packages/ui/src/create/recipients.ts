import { type Access, type AgentId, type Member, type Project, scopedId, splitScoped } from '@clawket/inbox';
import { say, t } from '../i18n/t';
import type { SeatRow } from '../store/state';

export interface Recipient extends SeatRow {
  /** Seat or seat/member, scoped to its source. */
  token: string;
  name: string;
  owner: string;
  member?: Member;
  online: boolean;
  locked: boolean;
  count: number;
}

export interface Start {
  agent?: AgentId;
  places?: ReadonlySet<string>;
  /** Only a tap, never a restored page or an incoming share, may check whether an Agent is signed in. */
  tapped: boolean;
  shortcut?: { what: 'voice' | 'camera' | 'photos' | 'skills'; done(): void };
}

export function canStart(access: Access, { source, seat }: SeatRow, member?: Member): boolean {
  if (access.full || access.loading) return true;
  // A main assistant can start another conversation. An invitation to one thread alone cannot.
  const grant = access.rules.find((rule) => !rule.keys && (!rule.main || member !== undefined) && rule.source === source.id
    && (!rule.agent || rule.agent === seat.id) && (!rule.person || rule.person === member?.id));
  return grant?.level === 'open';
}

/** A person is a recipient too. Its id, not its name or picture, chooses the assistant to write to. */
export function everyone(seats: readonly SeatRow[], access: Access): Recipient[] {
  const people: Recipient[] = [];
  for (const row of seats) {
    const { source, seat } = row;
    if (!source.me?.write || !source.host?.can.create || seat.state === 'absent') continue;
    const online = source.phase === 'live' && seat.state === 'ready';
    const count = new Map<string, number>();
    let uses = 0;
    for (const item of source.items) {
      if (item.job || item.agent !== seat.id) continue;
      uses++;
      if (item.place.kind === 'person') count.set(item.place.id, (count.get(item.place.id) ?? 0) + 1);
    }
    const members = seat.members?.length ? seat.members : [undefined];
    for (const member of members) {
      const own = member && splitScoped(member.id)?.id;
      if (member && !own) continue;
      people.push({
        ...row, member, token: own ? scopedId(source.id, `${seat.id}/${own}`) : row.id, owner: source.host.name,
        name: member?.name || say(seat.name), count: member ? count.get(member.id) ?? 0 : uses,
        online, locked: !canStart(access, row, member),
      });
    }
  }
  return people.sort((a, b) => Number(b.online) - Number(a.online) || Number(a.locked) - Number(b.locked) || b.count - a.count);
}

/** When two assistants are named alike on one computer, name their Agents too. */
export function which(who: Recipient, all: Recipient[]): string {
  const twins = all.filter((one) => one.token !== who.token && one.name === who.name);
  if (!twins.length) return '';
  return [
    twins.some((one) => one.seat.id !== who.seat.id) && say(who.seat.name),
    twins.some((one) => one.source.id !== who.source.id) && who.owner,
  ].filter(Boolean).join(' · ');
}

export function initial(all: Recipient[], last: string | undefined, start: Start) {
  const { agent, places } = start;
  const saved = all.find((one) => one.token === last);
  const matches = (who: Recipient) => !agent || agent === who.seat.id;
  const fromProject = places && all.find((who) => matches(who) && (who.member
    ? places.has(who.member.id)
    : who.seat.place === 'project' && [...places].some((id) => splitScoped(id)?.source === who.source.id)));
  const wanted = fromProject ?? (saved && matches(saved) ? saved : undefined) ?? all.find(matches);
  const who = wanted?.online && !wanted.locked ? wanted : all.find((one) => one.online && !one.locked);
  const missed = wanted && !wanted.online && who
    ? t(wanted.seat.state === 'signed-out' ? 'create.notSignedIn' : 'create.notConnected', {
        agent: [wanted.name, which(wanted, all)].filter(Boolean).join(' · '),
        other: [who.name, which(who, all)].filter(Boolean).join(' · '),
      }) : '';
  return { who, missed };
}

export function chooseProject(list: Project[], from: Start, saved?: string, previous?: Project | null): Project | undefined {
  if (previous === null) return;
  if (previous) {
    const same = list.find((one) => one.id === previous.id && one.path === previous.path);
    if (same) return same;
    const related = previous.repo ? list.filter((one) => one.repo === previous.repo) : [];
    // Never guess between two checkouts of the same repository.
    if (related.length === 1) return related[0];
  }
  return list.find((one) => from.places?.has(one.id)) ?? list.find((one) => one.id === saved);
}
