import { type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from 'react';
import { dayHeading, t } from '../i18n/t';
import type { Row } from '../store/merge';
import { firstOf, type Group } from './list';
import { type RowActions, RowView } from './row';
import { useShuffle } from './shuffle';

/** Rows that are drawn at first, and how many more each time the end comes near. */
const WINDOW = 60;

function Head({ group: { kind, rows }, seen }: { group: Group; seen: (rows: readonly Row[]) => void }) {
  if (kind === 'mine' || kind === 'working') return null;
  if (kind === 'assistants') return <h3>{t('home.assistants')}</h3>;
  if (kind === 'pinned') return <h3>{t('home.pinned')}</h3>;
  if (kind === 'day') return <h3>{dayHeading(rows[0]!.item.at)}</h3>;
  const fresh = rows.filter(({ asOf, item }) => item.unread && asOf === undefined);
  return (
    <h3>
      <span>{t('home.done')}</span>
      {fresh.length > 0 && <button onClick={() => seen(fresh)}>{t('home.allRead')}</button>}
    </h3>
  );
}

/** `scope`: what the user chose. Another choice begins at the top. */
export function List({ box, scope, groups, current, actions, older, before, children }: {
  box: RefObject<HTMLDivElement | null>;
  scope: string;
  groups: readonly Group[];
  current?: string;
  actions: RowActions;
  /** The user comes near the last row there is. */
  older?: () => void;
  before?: ReactNode;
  /** After the rows. */
  children?: ReactNode;
}) {
  const [window, setWindow] = useState({ scope, most: WINDOW });
  const most = window.scope === scope ? window.most : WINDOW;
  const count = groups.reduce((sum, { rows }) => sum + rows.length, 0);
  const filled = groups.filter(({ rows }) => rows.length > 0);
  const shown = firstOf(filled, most);
  useShuffle(box, `${scope} ${most}`, shown.flatMap(({ rows }) => rows.map(({ key }) => key)).join(' '));
  const last = useRef(scope);
  useLayoutEffect(() => {
    if (last.current !== scope) box.current?.scrollTo(0, 0);
    last.current = scope;
  }, [box, scope]);
  return (
    <div
      className="list"
      ref={box}
      onScroll={({ currentTarget: { clientHeight, scrollHeight, scrollTop } }) => {
        if (scrollHeight - scrollTop > clientHeight * 2) return;
        if (most < count) setWindow({ scope, most: most + WINDOW });
        else older?.();
      }}
    >
      {before}
      {/* No box around a group, or a row that moves to another one would lose the focus. */}
      {shown.flatMap((group, index) => [
        // It speaks for the whole group, however much of it is drawn.
        <Head key={`${group.kind} ${group.day ?? ''}`} group={filled[index]!} seen={(rows) => rows.forEach((row) => actions.mark(row, 'read'))} />,
        ...group.rows.map((row) => <RowView key={row.key} row={row} current={row.key === current} actions={actions} />),
      ])}
      {children}
    </div>
  );
}
