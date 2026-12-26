import { useRef, useState } from 'react';
import { t } from '../i18n/t';
import { Icon } from '../parts/icons';
import { Sheet } from '../parts/sheet';
import { Tile } from '../parts/tile';
import type { Project } from './projects';

/** More would not be looked through any more. */
const MOST = 14;

type Props = { projects: readonly Project[]; chosen?: string; choose: (id?: string) => void };

/** Stay mounted while a sheet moves to another region or the window changes size. */
export function ProjectButton({ projects, chosen, choose }: Props) {
  const [open, setOpen] = useState(false);
  const title = t('home.whichProject');
  return (
    <>
      <button className="ib projectButton" aria-label={title} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
        <Icon name="folder" />
      </button>
      {open && (
        <Sheet title={title} close={() => setOpen(false)}>
          {(leave) => (
            <div className="sheetBody choices">
              {projects.map(({ computer, id, name, row, mine }) => (
                <button key={id} className="choiceRow" aria-pressed={chosen === id} onClick={() => { choose(id === chosen ? undefined : id); leave(); }}>
                  <Tile source={row.source} name={name} icon={row.item.place.kind === 'none' ? undefined : row.item.place.icon} size={32} live={row.asOf === undefined} />
                  <span><b dir="auto">{name}</b>{computer && <small dir="auto">{computer}</small>}</span>
                  {chosen === id ? <Icon name="check" /> : mine > 0 && <small>{mine}</small>}
                </button>
              ))}
            </div>
          )}
        </Sheet>
      )}
    </>
  );
}

/** Choose one project to see only what belongs to it. Its name appears with the choice. */
export function ProjectStrip({ projects, chosen, choose, compact }: Props & { compact: boolean }) {
  // A project keeps its place, whatever happens in it. A new one comes last.
  const places = useRef<string[]>([]);
  for (const { id } of projects) if (!places.current.includes(id)) places.current.push(id);
  const shown = compact ? projects.filter(({ id }) => id === chosen)
    : projects.toSorted((a, b) => places.current.indexOf(a.id) - places.current.indexOf(b.id)).slice(0, MOST);
  return (
    <div className="projects" role="group" aria-label={t('home.whichProject')}>
      {shown.map(({ computer, id, mine, name, row }) => {
        const full = computer === undefined ? name : `${name} · ${computer}`;
        const isChosen = chosen === id;
        return (
          <button
            key={id}
            title={full}
            aria-label={compact ? `${t('home.clearFilter')} · ${full}` : mine ? t('home.projectTurn', { name: full, count: mine }) : full}
            aria-pressed={isChosen}
            className={chosen !== undefined && !isChosen ? 'dim' : undefined}
            onClick={() => choose(isChosen ? undefined : id)}
          >
            <Tile source={row.source} name={name} icon={row.item.place.kind === 'none' ? undefined : row.item.place.icon} size={compact ? 28 : 38} live={row.asOf === undefined} />
            <span aria-hidden="true"><b dir="auto">{full}</b></span>
            {compact && <Icon name="x" size={16} />}
          </button>
        );
      })}
    </div>
  );
}
