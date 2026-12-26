import { t } from '../i18n/t';
import type { Tab } from './list';

/** Why nothing stands here, and the one step that leads to something. */
export function Empty({ words, tab, isUp, isReading, isWaiting, isFiltered, mine, waited, working, clear, showWorking, saved, showAll }: {
  words: string;
  tab: Tab;
  /** A computer is there. Without one nobody can say that nothing waits. */
  isUp: boolean;
  isReading: boolean;
  /** A computer still searches. */
  isWaiting: boolean;
  isFiltered: boolean;
  /** Of everything, whatever is chosen. */
  mine: number;
  /** What waited on computers that are missing. */
  waited: { here: number; all: number };
  working: { here: number; all: number };
  clear: () => void;
  showWorking: () => void;
  saved: number;
  showAll: () => void;
}) {
  const away = (label: string, act: () => void) => <button className="pill" onClick={act}>{label}</button>;
  if (words) {
    if (isWaiting) return null;
    return (
      <div className="empty">
        <p>{t('parts.notFound', { text: words })}</p>
        {isFiltered && away(t('home.clearToSearch'), clear)}
      </div>
    );
  }
  if (isReading) return <div className="empty"><p>{t('home.reading')}</p></div>;
  if (!isUp) {
    return (
      <div className="empty">
        {saved > 0 && tab !== 'all'
          ? away(t('home.seeSaved'), showAll)
          : isFiltered ? away(t('home.clearFilter'), clear) : <p>{t('home.noSaved')}</p>}
      </div>
    );
  }
  if (tab === 'working') {
    return (
      <div className="empty">
        <p>{t(isFiltered ? 'home.noWorkHere' : 'home.noWork')}</p>
        {isFiltered && working.all > 0 && away(t('home.clearFilter'), clear)}
      </div>
    );
  }
  if (tab === 'all') {
    return (
      <div className="empty">
        <p>{t(isFiltered ? 'home.emptyHere' : 'home.empty')}</p>
        {isFiltered && away(t('home.clearFilter'), clear)}
      </div>
    );
  }
  const isElsewhere = isFiltered && !waited.here && (mine > 0 || waited.all > 0);
  // Something waits that cannot be answered now. The line about the missing computer says so.
  const isUnsure = waited.all > 0 && !isElsewhere;
  const next = working.here > 0 ? away(t('home.seeWorking', { count: working.here }), showWorking) : isElsewhere && away(t('home.clearFilter'), clear);
  if (isUnsure && !next) return null;
  return (
    <div className="empty">
      {!isUnsure && <p>{t(isElsewhere ? 'home.noneHere' : 'home.allAnswered')}</p>}
      {next}
    </div>
  );
}
