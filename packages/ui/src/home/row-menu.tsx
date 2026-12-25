import type { ItemAction } from '@clawket/inbox';
import { useEffect, useState } from 'react';
import { say, t } from '../i18n/t';
import { Menu, type MenuEntry, type Spot } from '../parts/menu';
import { Sheet } from '../parts/sheet';
import { useStore } from '../store/hooks';
import type { Row } from '../store/merge';

/** Its own actions, or else those of its Agent, for a device that may write. */
function mayDo({ host, item, me }: Row, action: ItemAction): boolean {
  const may = item.may ?? host.agents.find(({ id }) => id === item.agent)?.may;
  return me?.write === true && may?.includes(action) === true;
}

/** What can be done with a row, by its own computer and as far as that lets this device. */
export function RowMenu({ row, at, close, rename, done }: {
  row: Row;
  at: Spot;
  close: () => void;
  rename: () => void;
  /** Its computer has answered. */
  done: () => void;
}) {
  const store = useStore();
  const { host, item, key, level, me, source } = row;
  const mark = (what: 'read' | 'put' | 'back' | 'pin' | 'unpin') => () => void store.mark(key, what, item.at).then(done);
  const { opens } = item;
  const isOpen = level === 'open';
  // A device that may only look can say no more than that it has seen something.
  const mayWrite = me?.write === true;
  const all: (MenuEntry | false | undefined)[] = [
    mayWrite && item.mine && { name: t('home.noReply'), icon: 'done', act: mark('put') },
    mayWrite && item.put && { name: t('home.backToMe'), icon: 'again', act: mark('back') },
    item.unread && { name: t('home.markRead'), icon: 'check', act: mark('read') },
    mayWrite && { name: t(item.pinned ? 'home.unpin' : 'home.pin'), icon: 'pin', act: mark(item.pinned ? 'unpin' : 'pin') },
    isOpen && opens !== undefined && host.can.official && mayWrite && {
      name: t('home.openIn', { app: say(opens) }), icon: 'open',
      act: () => void store.act(source.id, 'official', { key }).then((opened) => opened && store.toast(t('conv.openedOn', { app: say(opened.app), name: host.name }))),
    },
    isOpen && mayDo(row, 'rename') && { name: t('conv.rename'), icon: 'edit', act: rename },
    isOpen && host.can.archive && mayDo(row, 'archive') && {
      name: t('conv.archive'), icon: 'archive',
      act: () => void store.act(source.id, 'archive', { key, on: true }).then((archived) => {
        if (archived) store.toast(t('home.archived'));
        done();
      }),
    },
  ];
  const entries = all.filter((entry): entry is MenuEntry => Boolean(entry));
  const isEmpty = entries.length === 0;
  useEffect(() => {
    if (isEmpty) close();
  }, [isEmpty, close]);
  if (isEmpty) return null;
  return (
    <Menu
      at={at}
      label={say(item.title)}
      close={close}
      entries={entries}
      note={row.asOf !== undefined ? t('home.away', { name: host.name }) : undefined}
    />
  );
}

export function RenameSheet({ row, close, done }: { row: Row; close: () => void; done: () => void }) {
  const store = useStore();
  const { key, item, source } = row;
  const [title, setTitle] = useState(() => say(item.title));
  const name = title.trim();
  return (
    <Sheet title={t('conv.rename')} close={close}>
      {(leave) => (
        <form
          className="sheetBody"
          onSubmit={(event) => {
            event.preventDefault();
            if (!name) return;
            leave();
            if (name !== say(item.title)) void store.act(source.id, 'rename', { key, title: name }).then(done);
          }}
        >
          <input className="field" dir="auto" aria-label={t('conv.name')} value={title} onChange={(event) => setTitle(event.target.value)} onFocus={(event) => event.target.select()} />
          <button className="wideBtn" disabled={!name}>{t('parts.ok')}</button>
        </form>
      )}
    </Sheet>
  );
}
