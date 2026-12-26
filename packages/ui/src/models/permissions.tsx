import type { Modes, Route, Text } from '@clawket/inbox';
import { useLayoutEffect, useRef, useState } from 'react';
import { useChatHost } from '../conversation/context';
import { say, t } from '../i18n/t';
import { Icon } from '../parts/icons';
import { Sheet } from '../parts/sheet';
import { useStore } from '../store/hooks';
import type { Row } from '../store/merge';
import { whyOf } from '../store/outbox';
import { canChoose, reviewPermissions } from '../store/permissions';

type Mode = Modes['modes'][number];
type Review = Awaited<ReturnType<typeof reviewPermissions>>;

function detail(mode: Mode) {
  if (mode.full) return t('conv.fullAbout');
  return say(mode.about) || (mode.id === 'workspace' ? t('conv.workspaceAbout') :
    mode.id === 'read-only' ? t('conv.readOnlyAbout') : '');
}

function Permissions({ row, close }: { row: Row; close(): void }) {
  const store = useStore();
  const host = useChatHost();
  const [review, show] = useState<Review>();
  const [error, fail] = useState<Text>();
  const [confirm, ask] = useState<Mode>();
  const [busy, wait] = useState(false);
  const guard = useRef(0);
  const active = useRef(false);
  const read = async () => {
    const ticket = ++guard.current;
    const closed = () => ticket !== guard.current;
    fail(undefined);
    show(undefined);
    ask(undefined);
    try {
      const next = await reviewPermissions(store, row.key, closed);
      if (!closed()) show(next);
    } catch (error) {
      if (!closed()) fail(whyOf(error));
    }
  };
  useLayoutEffect(() => {
    void read();
    return () => { guard.current++; };
  }, []);
  const choose = async (mode: Mode) => {
    if (!review || active.current) return;
    if (mode.full && confirm !== mode) return ask(mode);
    const ticket = guard.current;
    active.current = true;
    wait(true);
    try {
      await review.choose(mode, confirm === mode);
      if (guard.current === ticket) close();
    } catch (error) {
      if (guard.current === ticket) {
        fail(whyOf(error));
        ask(undefined);
        show(undefined);
      }
    } finally {
      active.current = false;
      if (guard.current === ticket) wait(false);
    }
  };
  const current = review?.modes.find((mode) => mode.id === review.now);
  return (
    <Sheet title={t('conv.permissions')} close={close}>
      {() => (
        <div className="sheetBody choices permissions">
          <p className="help"><bdi>{say(row.item.title)}</bdi> · <bdi>{row.host.name}</bdi></p>
          {host.prefs.demo === 'isolated' && <p className="help" data-sample>{t('conv.practice')}</p>}
          {error ? <>
            <p role="alert">{say(error)}</p>
            <button className="pill" onClick={read}>{t('parts.retry')}</button>
          </> : busy || !review ? (
            <p className="help" role="status">{t(busy ? 'conv.applying' : 'parts.opening')}</p>
          ) : <>
            {review.unencrypted && <p role="alert">{t('conv.directWarning')}</p>}
            {confirm ? <>
              <h3 dir="auto">{say(confirm.name)}</h3>
              <p>{t('conv.fullAbout')}</p>
              <button className="pill" onClick={() => ask(undefined)}>{t('parts.cancel')}</button>
              <button className="wideBtn" onClick={() => choose(confirm)}>{say(confirm.name)}</button>
            </> : <>
              {!current && <p role="status">{t(review.now === 'custom' ? 'conv.computerSettings' : 'conv.chooseAgain')}</p>}
              {review.modes.map((mode) => (
                <button key={mode.id} className="choiceRow" data-mode={mode.id} aria-pressed={mode === current} onClick={() => choose(mode)}>
                  <span>
                    <b dir="auto">{say(mode.name)}</b>
                    {detail(mode) && <small dir="auto">{detail(mode)}</small>}
                  </span>
                  {mode === current && <Icon name="check" size={18} />}
                </button>
              ))}
            </>}
          </>}
        </div>
      )}
    </Sheet>
  );
}

export function PermissionButton({ row, route }: { row: Row; route: Route }) {
  const [visible, show] = useState(false);
  const host = useChatHost();
  const store = useStore();
  const shared = canChoose(row, route);
  const native = !shared && row.source.kind === 'connection' && host.can.pages.includes('thread') &&
    route.how === 'no' && route.page === 'thread';
  if (!shared && !native) return null;
  const open = () => {
    if (shared) return show(true);
    const state = store.now();
    if (state.openKey !== row.key || state.opened?.source !== row.source || state.access.loading || !state.opened.me?.write) return;
    store.saveNow();
    host.send({ t: 'page', page: { name: 'thread', key: row.key } });
  };
  return <>
    <button className={route.how === 'no' ? 'pill' : 'modelChip'} data-permissions aria-haspopup="dialog" onClick={open}>
      <span>{t('conv.permissions')}</span><Icon name="fold" size={14} />
    </button>
    {visible && shared && <Permissions row={row} close={() => show(false)} />}
  </>;
}
