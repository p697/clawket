import { useEffect, useRef, useState } from 'react';
import { say, t } from '../i18n/t';
import { Icon } from '../parts/icons';
import { Sheet } from '../parts/sheet';
import { useShared, useSources, useStore } from '../store/hooks';
import { type Row, rowOf } from '../store/merge';
import type { SourceView } from '../store/sources';
import { currentRow, offers } from './actions';

interface Batch { keys: Set<string>; cursor?: string; busy?: true; failed?: true }
const first = (): Batch => ({ keys: new Set() });

/** A device may read a conversation that it cannot restore. An older device may not support the list at all. */
function ArchiveOf({ view, open }: { view: SourceView; open(row: Row): void }) {
  const store = useStore();
  const access = useShared((state) => state.access);
  const [batch, set] = useState(first);
  const [pending, wait] = useState<string>();
  const job = useRef(0);
  const load = async (before: Batch) => {
    const request = ++job.current;
    const { cursor, keys } = before;
    set({ cursor, keys, busy: true });
    try {
      const page = await store.ask(view.id, 'list', { of: 'archived', ...(cursor !== undefined && { cursor }) });
      if (request !== job.current) return;
      const added = page.items.filter((one) => one.archived).map(({ key }) => key);
      set({ keys: new Set([...keys, ...added]), cursor: page.cursor !== cursor ? page.cursor : undefined });
    } catch {
      if (request === job.current) set({ keys, cursor, failed: true });
    }
  };
  useEffect(() => {
    void load(first());
    return () => { job.current++; };
  }, []);
  const rows = view.items.flatMap((item) => {
    if (!item.archived || (!batch.failed && !batch.keys.has(item.key))) return [];
    const row = rowOf(view, access, item);
    return row ? [row] : [];
  }).sort((a, b) => b.item.at - a.item.at);
  const restore = async (row: Row) => {
    if (pending || !currentRow(store.now(), row, 'archive', view.epoch)) return;
    wait(row.key);
    try { await store.act(view.id, 'archive', { key: row.key, on: false }); }
    finally { wait(undefined); }
  };
  return (
    <section className="archive">
      <h3 dir="auto">{view.host?.name || t('home.unnamed')}</h3>
      {rows.map((row) => (
        <div key={row.key}>
          <button className="choiceRow" data-archived={row.key} onClick={() => open(row)}>
            <span><b dir="auto">{say(row.item.title)}</b><small dir="auto">{say(row.agentName)}</small></span>
          </button>
          {offers(row, 'archive') && <button className="pill" disabled={!!pending} data-restore={row.key}
            onClick={() => restore(row)}>{t('conv.unarchive')}</button>}
        </div>
      ))}
      {batch.busy ? <p className="help" role="status">{t('parts.opening')}</p> : batch.failed ? <>
        <p className="help" role="alert">{t('home.archiveFailed')}</p>
        <button className="pill" onClick={() => load(batch)}>{t('parts.retry')}</button>
      </> : batch.cursor !== undefined ? (
        <button className="pill" onClick={() => load(batch)}>{t('parts.more')}</button>
      ) : !rows.length && <p className="help">{t('home.archiveEmpty')}</p>}
    </section>
  );
}

export function Archive({ open }: { open(row: Row): void }) {
  const views = useSources().filter(({ host, items }) => host?.can.list && (host.can.archive || items.some((row) => row.archived)));
  const loading = useShared((state) => state.access.loading);
  const [visible, show] = useState(false);
  if (loading || !views.length) return null;
  const title = t('home.archiveList');
  return <>
    <button className="line" data-archive-list onClick={() => show(true)}><Icon name="archive" size={18} />{title}</button>
    {visible && <Sheet title={title} close={() => show(false)}>
      {() => (
        <div className="sheetBody">
          {views.map((view) => view.phase === 'live' ?
            <ArchiveOf key={view.epoch} view={view} open={(row) => { show(false); open(row); }} /> :
            <p key={view.id} className="help">{t('home.away', { name: view.host?.name || t('home.unnamed') })}</p>
          )}
        </div>
      )}
    </Sheet>}
  </>;
}
