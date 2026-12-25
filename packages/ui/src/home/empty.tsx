import { t } from '../i18n/t';
import type { Tab } from './list';

/** Why nothing stands here, and the one step that leads to something. */
export function Empty({ words, tab, isUp, isReading, isWaiting, isFiltered, mine, working, clear, showWorking }: {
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
  working: { here: number; all: number };
  clear: () => void;
  showWorking: () => void;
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
  if (!isUp && !isFiltered) return null;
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
  const isElsewhere = isFiltered && mine > 0;
  return (
    <div className="empty">
      <p>{t(isElsewhere ? 'home.noneHere' : 'home.allAnswered')}</p>
      {working.here > 0 ? away(t('home.seeWorking', { count: working.here }), showWorking) : isElsewhere && away(t('home.clearFilter'), clear)}
    </div>
  );
}
