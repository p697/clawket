import type { Item, Text } from '@clawket/inbox';
import { Fragment, useRef } from 'react';
import { say, t, times } from '../i18n/t';
import { Eyes } from '../parts/eyes';
import { Face } from '../parts/face';
import { Icon } from '../parts/icons';
import type { Spot } from '../parts/menu';
import type { Row } from '../store/merge';
import type { Tab } from './list';
import { useTouch } from './touch';

/** What a row needs that all rows share. */
export interface RowActions {
  /** Absent among what was found: nothing around a row says there what it is. */
  tab?: Tab;
  /** Rows that have to say which computer they are on. */
  isTold: (row: Row) => boolean;
  open: (row: Row) => void;
  menu: (row: Row, at: Spot) => void;
  held: () => void;
  mark: (row: Row, what: 'put' | 'read') => void;
}

/** Where it belongs and what else is worth knowing. Names keep their own reading direction. */
function Where({ item, agentName, computer, tab }: { item: Item; agentName: Text; computer?: string; tab?: Tab }) {
  const place = item.place.kind === 'none' ? undefined : item.place.name;
  // Old personal assistants often have the same name for the account, the place and the chat.
  const title = item.main ? say(item.title) : undefined;
  const parts: (Text | undefined | false)[] = [
    item.main && (!place || place === title) ? agentName : place ?? { say: 'name.loose' },
    computer !== place && computer !== title && computer,
    item.via ? item.via.name : item.job && { say: 'name.job' },
    item.pinned && (item.main || tab !== 'all') && t('home.pinned'),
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

function Standing({ row: { item, level }, tab }: { row: Row; tab?: Tab }) {
  if (level === 'locked') return <i className="locked" role="img" aria-label={t('home.locked')}><Icon name="lock" size={16} /></i>;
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

/** What a swipe does: nothing has to be answered, or it has been seen. */
function swipeOf({ asOf, item, me }: Row): 'put' | 'read' | undefined {
  if (item.mine) return me?.write ? 'put' : undefined;
  return item.state === 'done' && item.unread && asOf === undefined ? 'read' : undefined;
}

export function RowView({ row, current, actions }: { row: Row; current: boolean; actions: RowActions }) {
  const { item, key } = row;
  const { held, isTold, mark, menu, open, tab } = actions;
  const what = swipeOf(row);
  const button = useRef<HTMLButtonElement>(null);
  const { handlers, isDragged, pulled, release } = useTouch({
    // A button as wide as the thumb is on this text size, 84 px at first.
    room: () => (what ? button.current?.offsetWidth ?? (84 / 17) * parseFloat(getComputedStyle(document.documentElement).fontSize) : 0),
    open: () => open(row),
    menu: (at) => menu(row, at),
    held,
  });
  const line = say(item.line);
  const isPulled = what !== undefined && pulled !== 0;
  return (
    <div className="rowBox" data-id={key}>
      {isPulled && (
        <button
          ref={button}
          className="swipe"
          onClick={() => {
            release();
            mark(row, what);
          }}
        >
          {t(what === 'put' ? 'home.noReply' : 'home.seen')}
        </button>
      )}
      <button
        className={['row', item.unread && 'fresh', isDragged && 'dragged'].filter(Boolean).join(' ')}
        data-key={key}
        aria-current={current || undefined}
        style={isPulled ? { transform: `translateX(calc(var(--dir) * ${pulled}px))` } : undefined}
        {...handlers}
      >
        <Face row={row} />
        <span className="rowText">
          <span className="l1">
            <b dir="auto">{say(item.title)}</b>
            <time>{times.when(item.at)}</time>
          </span>
          {line && <span className="l2" dir="auto">{line}</span>}
          <span className="l3">
            <Where item={item} agentName={row.agentName} computer={isTold(row) ? row.host.name : undefined} tab={tab} />
            <Standing row={row} tab={tab} />
          </span>
        </span>
      </button>
    </div>
  );
}
