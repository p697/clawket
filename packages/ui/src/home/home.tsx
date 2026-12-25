import { Fragment, useState } from 'react';
import { dayHeading, t } from '../i18n/t';
import { Thumb } from '../parts/thumb';
import { useCounts, useItems, useShared } from '../store/hooks';
import type { Row } from '../store/merge';
import { RowView, type Tab } from './row';

const DAY = 24 * 60 * 60_000;
const NOTHING = { mine: 'home.allAnswered', working: 'home.noWork', all: 'home.empty' } as const;

const pinnedFirst = (rows: readonly Row[]): Row[] => rows.toSorted((a, b) => Number(b.item.pinned) - Number(a.item.pinned));

export function Home({ current, open }: {
  /** Key of the conversation beside the list. */
  current?: string;
  open: (row: Row) => void;
}) {
  const rows = useItems();
  const counts = useCounts();
  const ready = useShared((state) => state.ready);
  const [tab, setTab] = useState<Tab>('mine');
  const mine = rows.filter(({ item }) => item.mine);
  const working = rows.filter(({ item }) => item.state === 'run');
  const done = rows.filter(({ item, host }) =>
    item.state === 'done' && !item.put && item.at > host.since && (item.unread || item.at > Date.now() - DAY));
  const tabs = [
    ['mine', t('home.tabMine'), counts.mine],
    ['working', t('home.tabWorking'), counts.working],
    ['all', t('home.tabAll'), 0],
  ] as const;

  const view = (row: Row) =>
    <RowView key={row.key} row={row} tab={tab} current={row.key === current} open={() => open(row)} />;
  const pinned = rows.filter(({ item }) => item.pinned);
  const empty = tab === 'all' ? !rows.length : tab === 'working' ? !working.length : !mine.length && !done.length;
  return (
    <section className="home">
      <header className="top">
        <h1>
          <span key={counts.mine ? 'some' : 'none'}>
            {counts.mine ? t('home.yourTurn', { count: counts.mine }) : t('home.nothing')}
          </span>
        </h1>
      </header>
      <div className="tabs">
        <div role="tablist" aria-label={t('home.whichOnes')}>
          <Thumb on={tab} />
          {tabs.map(([name, label, count]) => (
            <button key={name} role="tab" aria-selected={tab === name} onClick={() => setTab(name)}>
              {label}
              {count > 0 && <small>{count}</small>}
            </button>
          ))}
        </div>
      </div>
      <div className="list" key={tab}>
        {tab === 'mine' && pinnedFirst(mine).map(view)}
        {tab === 'mine' && done.length > 0 && <h3>{t('home.done')}</h3>}
        {tab === 'mine' && done.map(view)}
        {tab === 'working' && pinnedFirst(working).map(view)}
        {tab === 'all' && pinned.length > 0 && <h3>{t('home.pinned')}</h3>}
        {tab === 'all' && pinned.map(view)}
        {tab === 'all' && rows.filter(({ item }) => !item.pinned).map((row, index, list) => {
          const day = dayHeading(row.item.at);
          const before = list[index - 1];
          return (
            <Fragment key={row.key}>
              {(!before || dayHeading(before.item.at) !== day) && <h3>{day}</h3>}
              {view(row)}
            </Fragment>
          );
        })}
        {empty && (
          <div className="empty">
            <p>{t(ready ? NOTHING[tab] : 'home.reading')}</p>
          </div>
        )}
      </div>
    </section>
  );
}
