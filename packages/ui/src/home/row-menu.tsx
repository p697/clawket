import { splitScoped, type UiHost } from '@clawket/inbox';
import { useEffect, useState } from 'react';
import { say, t } from '../i18n/t';
import { Icon } from '../parts/icons';
import { Menu, type MenuEntry, type Spot } from '../parts/menu';
import { Sheet } from '../parts/sheet';
import { useShared, useStore } from '../store/hooks';
import type { Row } from '../store/merge';
import { whyOf } from '../store/outbox';
import { type Change, currentRow, hasPending, mayDo, offers } from './actions';

/** What can be done with a row, by its own computer and as far as that lets this device. */
export function RowMenu({ row, at, close, rename, done, confirm, inside, reading = [] }: {
  reading?: MenuEntry[];
  confirm: (change: Change) => void;
  inside?: boolean;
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
  const primary: (MenuEntry | false | undefined)[] = inside ? [] : [
    mayWrite && item.mine && { name: t('home.noReply'), icon: 'done', act: mark('put') },
    mayWrite && item.put && { name: t('home.backToMe'), icon: 'again', act: mark('back') },
    item.unread && { name: t('home.markRead'), icon: 'check', act: mark('read') },
    mayWrite && { name: t(item.pinned ? 'home.unpin' : 'home.pin'), icon: 'pin', act: mark(item.pinned ? 'unpin' : 'pin') },
    isOpen && opens !== undefined && host.can.official && mayWrite && {
      name: t('home.openIn', { app: say(opens) }), icon: 'open',
      act: () => void store.act(source.id, 'official', { key }).then((opened) => opened && store.toast(t('conv.openedOn', { app: say(opened.app), name: host.name }))),
    },
  ];
  const all: (MenuEntry | false | undefined)[] = [
    ...reading,
    ...primary,
    isOpen && mayDo(row, 'rename') && { name: t('conv.rename'), icon: 'edit', act: rename },
    offers(row, 'archive') && {
      name: t(item.archived ? 'conv.unarchive' : 'conv.archive'), icon: 'archive',
      act: () => {
        if (!currentRow(store.now(), row, 'archive')) return;
        void store.act(source.id, 'archive', { key, on: !item.archived }).then((archived) => {
          if (archived) store.toast(t(item.archived ? 'parts.ok' : 'home.archived'));
          done();
        });
      },
    },
    offers(row, 'reset') && { name: t('conv.reset'), icon: 'again', act: () => confirm('reset') },
    offers(row, 'remove') && { name: t(item.removeKind === 'delete' ? 'home.delete' : 'conv.remove'), icon: 'x', act: () => confirm('remove') },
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

interface Pending { row: Row; action: Change; epoch: number }

export function useConfirmation(done: () => void) {
  const store = useStore();
  const [pending, show] = useState<Pending>();
  const confirm = (row: Row, action: Change) => {
    const epoch = store.now().sources.find((one) => one.source === row.source)?.epoch;
    if (epoch !== undefined && currentRow(store.now(), row, action)) show({ row, action, epoch });
  };
  return {
    confirm,
    sheet: pending && <Confirm {...pending} done={done} close={() => show(undefined)} />,
  };
}

function Confirm({ row, action, epoch, done, close }: Pending & { done(): void; close(): void }) {
  const store = useStore();
  const state = useShared((now) => now);
  const current = currentRow(state, row, action, epoch);
  const blocked = current && hasPending(state, current);
  const [working, wait] = useState(false);
  const { key, source } = row;
  const label = t(action === 'reset' ? 'conv.reset' : row.item.removeKind === 'delete' ? 'home.delete' : 'conv.remove');
  const change = async () => {
    const fresh = currentRow(store.now(), row, action, epoch);
    if (working || !fresh || hasPending(store.now(), fresh)) return;
    wait(true);
    try {
      await store.ask(source.id, action, { key });
      if (action === 'reset' && store.now().openKey === key && currentRow(store.now(), row, action, epoch)) {
        await store.refresh(key);
      }
    } catch (error) {
      const why = whyOf(error);
      if (action !== 'remove' || why.say !== 'route.gone') {
        store.toast(why);
        return;
      }
    } finally { wait(false); }
    close();
    done();
  };
  return (
    <Sheet title={label} close={close}>
      {(leave) => (
        <div className="sheetBody confirmChange">
          <bdi>{say(row.item.title)} · {row.host.name}</bdi>
          <p>{t(action === 'reset' ? 'conv.resetWhy' : row.item.removeKind === 'hide' ? 'conv.removeHide' : 'conv.removeDelete')}</p>
          {!current && <p role="alert">{say({ say: 'error.unsupported' })}</p>}
          {!blocked && action === 'remove' && row.item.removeKind === 'delete' && <p>{t('home.deleteDrafts')}</p>}
          {blocked && <p role="alert">{t('home.finishFirst')}</p>}
          <button className="pill" onClick={leave}>{t('parts.cancel')}</button>
          <button className="wideBtn" data-confirm-change={action} onClick={change} disabled={working || !current || blocked}>{label}</button>
        </div>
      )}
    </Sheet>
  );
}

/** Only the actions not already beside the conversation title. */
export function ConversationMenu({ row, host, reading: tools, manage }: { row: Row; host: UiHost; reading: MenuEntry[]; manage: boolean }) {
  const [at, set] = useState<Spot>();
  const [naming, rename] = useState(false);
  const done = () => {};
  const change = useConfirmation(done);
  const place = row.item.place;
  const member = place.kind === 'person' ? splitScoped(place.id) : undefined;
  const canManage = manage && host.kind === 'phone' && host.can.pages.includes('agent') && row.source.kind === 'connection' &&
    row.level === 'open' && row.me?.write && (place.kind !== 'person' || member?.source === row.source.id);
  const entry: MenuEntry | undefined = canManage ? {
    icon: 'sliders',
    name: t('devices.manage', { agent: place.kind === 'person' ? place.name : say(row.agentName) }),
    act: () => host.send({ t: 'page', page: { name: 'agent', source: row.source.id, agent: member?.id ?? row.item.agent } }),
  } : undefined;
  const reading = entry ? [...tools, entry] : tools;
  const actions = manage && (mayDo(row, 'rename') || offers(row, 'archive') || offers(row, 'remove') || offers(row, 'reset'));
  if (!actions && !reading.length) return null;
  return <>
    <button className="ib" data-commands aria-label={t('parts.more')} aria-haspopup="menu" onClick={(event) => {
      const { left, right, bottom } = event.currentTarget.getBoundingClientRect();
      set({ x: (left + right) / 2, y: bottom, end: true });
    }}><Icon name="more" /></button>
    {at && !actions && <Menu label={say(row.item.title)} at={at} entries={reading} close={() => set(undefined)} />}
    {at && actions && <RowMenu reading={reading} row={row} at={at} close={() => set(undefined)} rename={() => rename(true)}
      confirm={(action) => change.confirm(row, action)} done={done} inside />}
    {naming && <RenameSheet row={row} close={() => rename(false)} done={done} />}
    {change.sheet}
  </>;
}
