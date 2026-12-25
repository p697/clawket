import { useRef } from 'react';
import { t } from '../i18n/t';
import { Tile } from '../parts/tile';
import type { Project } from './projects';

/** More would not be looked through any more. */
const MOST = 14;

/** Choose one project to see only what belongs to it. Its name appears with the choice. */
export function ProjectStrip({ projects, chosen, choose }: { projects: readonly Project[]; chosen?: string; choose: (id?: string) => void }) {
  // A project keeps its place, whatever happens in it. A new one comes last.
  const places = useRef<string[]>([]);
  for (const { id } of projects) if (!places.current.includes(id)) places.current.push(id);
  const shown = projects.toSorted((a, b) => places.current.indexOf(a.id) - places.current.indexOf(b.id)).slice(0, MOST);
  return (
    <div className="projects" role="group" aria-label={t('home.whichProject')}>
      {shown.map(({ computer, id, mine, name, row }) => {
        const full = computer === undefined ? name : `${name} · ${computer}`;
        const isChosen = chosen === id;
        return (
          <button
            key={id}
            title={full}
            aria-label={mine ? t('home.projectTurn', { name: full, count: mine }) : full}
            aria-pressed={isChosen}
            className={chosen !== undefined && !isChosen ? 'dim' : undefined}
            onClick={() => choose(isChosen ? undefined : id)}
          >
            <Tile source={row.source} name={name} icon={row.item.place.kind === 'none' ? undefined : row.item.place.icon} size={38} live={row.asOf === undefined} />
            <span aria-hidden="true"><b dir="auto">{full}</b></span>
          </button>
        );
      })}
    </div>
  );
}
