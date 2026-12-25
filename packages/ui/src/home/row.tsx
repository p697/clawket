import type { Item, Text } from '@clawket/inbox';
import { Fragment } from 'react';
import { say, t, times } from '../i18n/t';
import { Eyes } from '../parts/eyes';
import { Face } from '../parts/face';
import type { Row } from '../store/store';

export type Tab = 'mine' | 'working' | 'all';

/** Where it belongs and what else is worth knowing. Names keep their own reading direction. */
function Where({ item, tab }: { item: Item; tab: Tab }) {
  const parts: (Text | undefined | false)[] = [
    item.place.kind === 'none' ? { say: 'name.loose' } : item.place.name,
    item.via ? item.via.name : item.job && { say: 'name.job' },
    item.pinned && tab !== 'all' && t('home.pinned'),
    item.queued !== undefined && item.queued > 0 && t('home.queued', { count: item.queued }),
  ];
  const words = parts.map((part) => (part ? say(part) : '')).filter(Boolean);
  return (
    <span className="where">
      {words.map((word, index) => (
        <Fragment key={index}>
          {index > 0 && ' · '}
          <bdi>{word}</bdi>
        </Fragment>
      ))}
    </span>
  );
}

function Standing({ item, tab }: { item: Item; tab: Tab }) {
  if (item.mine) return <em className={item.state === 'stuck' ? 'tStuck' : 'tAsk'}>{say({ say: `state.${item.state}` })}</em>;
  if (item.state === 'run' && tab !== 'working') {
    return (
      <em className="tRun">
        <Eyes />
        {say({ say: 'state.run' })}
      </em>
    );
  }
  return item.unread ? <i className="dot" role="img" aria-label={t('home.unread')} /> : null;
}

export function RowView({ row, tab, current, open }: { row: Row; tab: Tab; current: boolean; open: () => void }) {
  const { item } = row;
  const line = say(item.line);
  return (
    <button className={item.unread ? 'row fresh' : 'row'} data-key={row.key} aria-current={current || undefined} onClick={open}>
      <Face row={row} />
      <span className="rowText">
        <span className="l1">
          <b dir="auto">{say(item.title)}</b>
          <time>{times.when(item.at)}</time>
        </span>
        {line && <span className="l2" dir="auto">{line}</span>}
        <span className="l3">
          <Where item={item} tab={tab} />
          <Standing item={item} tab={tab} />
        </span>
      </span>
    </button>
  );
}
