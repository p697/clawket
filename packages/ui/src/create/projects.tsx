import type { Project } from '@clawket/inbox';
import { useState } from 'react';
import { say, t } from '../i18n/t';
import { Icon } from '../parts/icons';
import { Sheet } from '../parts/sheet';
import { Tile } from '../parts/tile';
import type { Recipient } from './recipients';

export function Projects({ who, list, current, select, close }: {
  who: Recipient; list: Project[]; current?: Project; select(project?: Project): void; close(): void;
}) {
  const [query, write] = useState('');
  const [more, all] = useState(false);
  const filtered = list.filter(({ name, path }) => [name, path].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  const shown = more || query.trim() ? filtered : filtered.slice(0, 12);
  return (
    <Sheet title={t('create.whichProject')} close={close}>
      {(leave) => (
        <div className="sheetBody choices">
          <input type="search" dir="auto" placeholder={t('create.searchProjects')} aria-label={t('create.searchProjects')}
            value={query} onChange={(e) => write(e.target.value)} />
          {who.seat.folders && <p className="help">{say(who.seat.folders)}</p>}
          {!query && <button className="choiceRow" aria-pressed={!current} onClick={() => { select(); leave(); }}>
            <Icon name="x" size={18} /><span>{t('create.looseNote')}</span>{!current && <Icon name="check" size={18} />}
          </button>}
          {shown.map((project) => (
            <button key={project.id} className="choiceRow" data-project={project.id} aria-pressed={current?.id === project.id}
              onClick={() => { select(project); leave(); }}>
              <Tile size={32} source={who.source.source} icon={project.icon} name={project.name} live={who.online} />
              <span><b dir="auto">{project.name}</b><small dir="ltr">{project.path}</small></span>
              {current?.id === project.id && <Icon name="check" size={18} />}
            </button>
          ))}
          {shown.length < filtered.length && (
            <button className="pill" onClick={() => all(true)}>{t('create.older', { count: filtered.length - shown.length })}</button>
          )}
          {!!query && !filtered.length && <p className="help">{t('parts.notFound', { text: query })}</p>}
        </div>
      )}
    </Sheet>
  );
}
