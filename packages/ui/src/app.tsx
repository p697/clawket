import type { UiHost } from '@clawket/inbox';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Conversation } from './conversation/conversation';
import { Home } from './home/home';
import { t } from './i18n/t';
import { useWide } from './layout';
import { afterPaint, Pictures } from './parts/pictures';
import { type Row, type Store, useStore } from './store/store';

/** Length of `--slow`. The page that leaves is drawn until it is gone. */
const LEAVING_MS = 340;

/**
 * What stands beside the list until the user opens something: what needs them first, then what is new.
 * Never one of a 3.x connection, where reading a conversation starts the Agent on the computer. Only the
 * user may do that: section 13 of docs/4.0/unified-architecture.md.
 */
function firstOf(rows: readonly Row[]): Row | undefined {
  const free = rows.filter(({ source }) => source.kind !== 'connection');
  return free.find(({ item }) => item.mine) ?? free.find(({ item }) => item.unread) ?? free[0];
}

export function App({ host, store }: { host: UiHost; store: Store }) {
  const { rows, ready, convs } = useStore(store);
  const wide = useWide();
  const [opened, setOpened] = useState<string>();
  const [leaving, setLeaving] = useState<string>();
  const [pictures, setPictures] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const shown = rows.find(({ key }) => key === (opened ?? leaving));

  // Reading belongs to the opening and not to an effect, so that nothing but an opening reads.
  const open = (row: Row) => {
    clearTimeout(timer.current);
    setLeaving(undefined);
    setOpened(row.key);
    store.show(row);
  };
  const back = () => {
    // Nothing lies above a list that has the conversation beside it.
    if (wide) return;
    clearTimeout(timer.current);
    setLeaving(opened);
    setOpened(undefined);
    store.show(undefined);
    timer.current = setTimeout(() => setLeaving(undefined), host.look.reduceMotion ? 0 : LEAVING_MS);
  };
  useLayoutEffect(() => {
    const first = wide && !shown ? firstOf(rows) : undefined;
    if (first) open(first);
  }, [wide, shown, rows]);
  const latest = useRef(back);
  latest.current = back;
  useEffect(() => host.on((message) => {
    if (message.t === 'back') latest.current();
  }), [host]);
  const written = ready || rows.length > 0;
  useEffect(() => (written ? afterPaint(() => setPictures(true)) : undefined), [written]);

  return (
    <Pictures value={pictures}>
      <div className="app">
        <div className={!wide && opened && shown ? 'pane left behind' : 'pane left'}>
          <Home rows={rows} ready={ready} current={wide ? shown?.key : undefined} open={open} />
        </div>
        {(wide || shown) && (
          <div className={!wide && !opened ? 'pane right leaving' : 'pane right'} key={wide ? 'beside' : 'over'}>
            {shown ? (
              <Conversation key={shown.key} row={shown} conv={convs[shown.key]} back={wide ? undefined : back} />
            ) : (
              <div className="empty">
                <p>{t('home.pickOne')}</p>
              </div>
            )}
          </div>
        )}
      </div>
    </Pictures>
  );
}
