import type { UiHost } from '@clawket/inbox';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Conversation } from './conversation/conversation';
import { Home } from './home/home';
import { t } from './i18n/t';
import { useWide } from './layout';
import { afterPaint, Pictures } from './parts/pictures';
import { useItems, useShared, useStore } from './store/hooks';
import type { Row } from './store/merge';

/** Length of `--slow`. The page that leaves is drawn until it is gone. */
const LEAVING_MS = 340;

/**
 * What stands beside the list until the user opens something: what needs them first, then what is new.
 * Never one of a 3.x connection, where reading a conversation starts the Agent on the computer. Only the
 * user may do that: section 13 of docs/4.0/unified-architecture.md.
 */
function firstOf(rows: readonly Row[]): Row | undefined {
  const free = rows.filter(({ level, source }) => source.kind !== 'connection' && level !== 'locked');
  return free.find(({ item }) => item.mine) ?? free.find(({ item }) => item.unread) ?? free[0];
}

export function App({ host }: { host: UiHost }) {
  const store = useStore();
  const rows = useItems();
  const ready = useShared((state) => state.ready);
  const openKey = useShared((state) => state.openKey);
  const opened = useShared((state) => state.opened);
  const wide = useWide();
  const [leaving, setLeaving] = useState<Row>();
  const [pictures, setPictures] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const shown = openKey === undefined ? leaving : opened;

  const open = (row: Row) => {
    clearTimeout(timer.current);
    setLeaving(undefined);
    store.open(row.key);
  };
  const back = () => {
    // Nothing lies above a list that has the conversation beside it.
    if (wide || openKey === undefined) return;
    clearTimeout(timer.current);
    setLeaving(opened);
    store.close();
    timer.current = setTimeout(() => setLeaving(undefined), host.look.reduceMotion ? 0 : LEAVING_MS);
  };
  useLayoutEffect(() => {
    const first = wide && openKey === undefined ? firstOf(rows) : undefined;
    if (first) store.open(first.key, 'page');
  }, [store, wide, openKey, rows]);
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
        <div className={!wide && opened ? 'pane left behind' : 'pane left'}>
          <Home current={wide ? openKey : undefined} open={open} />
        </div>
        {(wide || shown) && (
          <div className={!wide && !opened ? 'pane right leaving' : 'pane right'} key={wide ? 'beside' : 'over'}>
            {shown ? (
              <Conversation key={shown.key} row={shown} back={wide ? undefined : back} />
            ) : (
              <div className="empty">
                <p>{t(openKey === undefined ? 'home.pickOne' : 'home.reading')}</p>
              </div>
            )}
          </div>
        )}
      </div>
    </Pictures>
  );
}
