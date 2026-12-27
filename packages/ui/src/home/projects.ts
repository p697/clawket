import type { Row } from '../store/merge';

/** A project or an assistant to look at alone. One repository is one project, on however many computers it is. */
export interface Project {
  id: string;
  /** `place.id` of all that belong to it. */
  places: ReadonlySet<string>;
  name: string;
  /** Only where two have the same name. */
  computer?: string;
  /** Whose picture it shows. */
  row: Row;
  mine: number;
}
type Placed = Extract<Row['item']['place'], { id: string }>;

/** Two folders of one repository on the same computer are two projects there, so they are never made one. */
function splitRepos(places: readonly { place: Placed; source: string }[]): ReadonlySet<string> {
  const first = new Map<string, string>();
  const split = new Set<string>();
  for (const { place: { id, repo }, source } of places) {
    if (repo === undefined) continue;
    const spot = `${source} ${repo}`;
    if ((first.get(spot) ?? id) !== id) split.add(repo);
    first.set(spot, id);
  }
  return split;
}

/** Whatever is going on, or has happened since the user counts. The most recent first. */
export function projectsOf(rows: readonly Row[]): Project[] {
  const placed = rows.flatMap((row) => {
    const { host, item, level, source } = row;
    const isRecent = item.mine || item.unread || item.state === 'run' || item.at > host.since;
    if (item.place.kind === 'none' || item.job || level === 'locked') return [];
    return [{ row, place: item.place, source: source.id, isRecent }];
  });
  const split = splitRepos(placed);
  const all = new Map<string, Project & { places: Set<string> }>();
  const recent = new Set<string>();
  for (const { isRecent, place, row } of placed) {
    const { id: own, name, repo } = place;
    const id = repo !== undefined && !split.has(repo) ? repo : own;
    const project = all.get(id) ?? { id, places: new Set<string>(), name, row, mine: 0 };
    all.set(id, project);
    project.places.add(own);
    if (row.item.mine) project.mine += 1;
    if (isRecent) recent.add(id);
    // A computer that is there can show the picture.
    if (project.row.asOf !== undefined && row.asOf === undefined) project.row = row;
  }
  const projects = [...all.values()].filter(({ id }) => recent.has(id));
  const first = new Map<string, string>();
  const shared = new Set<string>();
  for (const { name, row } of projects) {
    if ((first.get(name) ?? row.source.id) !== row.source.id) shared.add(name);
    first.set(name, row.source.id);
  }
  return projects.map((project) => shared.has(project.name) ? { ...project, computer: project.row.host.name } : project);
}
