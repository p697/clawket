import { matchesRecipient, quoteBlock, quoteSource, splitKey, type Turn, type UiHost } from '@clawket/inbox';
import { type KeyboardEvent, type MouseEvent, type PointerEvent, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { NoAnswer } from '../host/no-answer';
import { say, t } from '../i18n/t';
import { useBeside, useLayer } from '../layers';
import { Icon, type IconName } from '../parts/icons';
import { Sheet } from '../parts/sheet';
import { useItems, useStore } from '../store/hooks';
import type { Row } from '../store/merge';
import { useChatHost, useCopy } from './context';

interface Message { turn: string; text: string; reply?: string }
const accepts = (row: Row, current: string) => row.key !== current && row.level === 'open' &&
  row.me?.write && row.asOf === undefined && !row.item.job;

/** The other room receives only what the reader saw. Preparing its draft never sends a message. */
function Elsewhere({ row, text, close }: { row: Row; text: string; close(): void }) {
  const host = useChatHost();
  const store = useStore();
  const rows = useItems();
  const [query, write] = useState('');
  const [limit, expand] = useState(40);
  const chat = quoteSource(say(row.item.title), splitKey(row.key)?.session ?? '', say(row.agentName));
  const block = quoteBlock({ text, attribution: t('conv.quoteFrom', { chat }) });
  const list = rows.filter((other) => accepts(other, row.key) &&
    matchesRecipient(query, say(other.item.title), say(other.agentName), other.host.name));
  const add = (other: Row) => {
    const now = store.now();
    const target = now.rows.find((one) => one.key === other.key && one.source === other.source);
    if (!target || now.access.loading || now.openKey !== row.key || !accepts(target, row.key)) return;
    if (!now.sources.some((one) => one.source === target.source && one.phase === 'live')) return;
    store.addDraft(target.key, { text: now.drafts[target.key]?.text ? block.trimEnd() : block });
    close();
    if (target.source.kind === 'connection' && !target.host.can.conv) {
      store.saveNow();
      host.send({ t: 'page', page: { name: 'thread', key: target.key } });
    } else store.open(target.key);
  };
  return (
    <Sheet title={t('conv.draftElsewhere')} close={close}>
      {() => (
        <div className="sheetBody transfer">
          <p>{t('conv.draftOnly')}</p>
          <div dir="auto">{block}</div>
          <input type="search" dir="auto" aria-label={t('conv.chooseChat')} placeholder={t('conv.chooseChat')}
            value={query} onChange={(event) => { write(event.target.value); expand(40); }} />
          {!list.length && <p>{t('parts.notFound', { text: query || t('home.tabAll') })}</p>}
          {list.slice(0, limit).map((item) => (
            <button key={item.key} data-to={item.key} onClick={() => add(item)}>
              <bdi>{say(item.item.title)}</bdi>
              <small><bdi>{say(item.agentName)}</bdi> · <bdi>{item.host.name}</bdi></small>
            </button>
          ))}
          {list.length > limit && <button className="pill" onClick={() => expand(limit + 40)}>{t('parts.more')}</button>}
        </div>
      )}
    </Sheet>
  );
}

function Actions({ row, message, write, close }: { row: Row; message: Message; write: boolean; close(): void }) {
  const store = useStore();
  const host = useChatHost();
  const copy = useCopy();
  const aside = useBeside(close);
  const { text, reply, turn } = message;
  const { key } = row;
  const others = useItems().some((other) => accepts(other, key));
  const [forward, to] = useState<string>();
  const [favorite, held] = useState<boolean>();
  const [busy, wait] = useState(false);
  const selection = useRef('');
  const box = useRef<HTMLDivElement>(null);
  useLayer(close, { on: !forward });
  useEffect(() => {
    if (!reply || !host.can.favorites) return;
    let gone = false;
    void host.ask({ t: 'favorites', key }).then((ids) => {
      if (!gone) held(ids.includes(reply));
    }, () => {});
    return () => { gone = true; };
  }, [host, key, reply]);
  useEffect(() => {
    if (forward) return;
    const last = document.activeElement;
    box.current?.querySelector('button')?.focus({ preventScroll: true });
    const update = () => {
      const range = getSelection();
      const area = box.current?.querySelector('.extract');
      selection.current = range && area?.contains(range.anchorNode) && area.contains(range.focusNode) ? range.toString() : '';
    };
    document.addEventListener('selectionchange', update);
    return () => {
      document.removeEventListener('selectionchange', update);
      if (last instanceof HTMLElement && last.isConnected) last.focus({ preventScroll: true });
    };
  }, [forward]);
  if (forward) return <Elsewhere row={row} text={forward} close={close} />;
  const selected = () => selection.current.trim() ? selection.current : text;
  const cite = () => {
    const before = store.now().drafts[key];
    store.draft(key, { ...before, text: quoteBlock({ text: selected() }) + (before?.text ?? '') });
    close();
    requestAnimationFrame(() => {
      if (store.now().openKey !== key) return;
      const input = document.querySelector<HTMLTextAreaElement>('.conv .composeLine textarea');
      input?.focus({ preventScroll: true });
      input?.setSelectionRange(input.value.length, input.value.length);
    });
  };
  const keep = async () => {
    if (!reply || favorite === undefined || busy) return;
    wait(true);
    try {
      await host.ask({ t: 'favorite', key, turn, reply, text, on: !favorite });
      close();
    } catch {
      store.toast({ say: 'error.other' });
    } finally { wait(false); }
  };
  const poster = () => {
    if (!reply) return;
    const text = selected();
    close();
    void host.ask({ t: 'poster', key, turns: [{ id: turn, reply: [{ id: reply, text }] }] })
      .catch(() => store.toast({ say: 'error.other' }));
  };
  const share = () => {
    const part = selected();
    close();
    void host.ask({ t: 'share', text: part }).catch((error) => {
      if (!(error instanceof NoAnswer && error.code === 'cancelled')) store.toast({ say: 'error.other' });
    });
  };
  const action = (icon: IconName, label: string, act: () => void) => (
    <button disabled={busy} onMouseDown={(event) => event.preventDefault()} onClick={act}>
      <Icon name={icon} size={19} />{label}
    </button>
  );
  return createPortal(
    <div className="veil messageVeil" {...aside}>
      <div ref={box} role="dialog" aria-modal="true" aria-label={t('parts.more')} className="messageTools"
        onKeyDown={(e) => {
          if (e.key !== 'Tab' && e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
          const buttons = [...e.currentTarget.querySelectorAll('button')];
          const delta = e.key === 'Tab' ? e.shiftKey ? -1 : 1 : (e.key === 'ArrowRight') !== host.rtl ? 1 : -1;
          e.preventDefault();
          buttons[(buttons.indexOf(document.activeElement as HTMLButtonElement) + delta + buttons.length) % buttons.length]?.focus();
        }}>
        <button className="ib closeActions" aria-label={t('parts.close')} onClick={close}><Icon name="x" size={16} /></button>
        <div className="extract" dir="auto">{text}</div>
        <div className="actions">
          {action('copy', t('parts.copy'), () => { copy(selected()); close(); })}
          {write && action('quote', t('conv.quote'), cite)}
          {others && action('forward', t('conv.addDraft'), () => to(selected()))}
          {favorite !== undefined && action('star', t(favorite ? 'conv.unfavorite' : 'conv.favorite'), keep)}
          {host.can.share && action('share', t('conv.share'), share)}
          {host.can.poster && row.source.kind === 'connection' && reply && action('picture', t('conv.poster'), poster)}
        </div>
      </div>
    </div>, document.body,
  );
}

export function useMessageMenu(host: UiHost, row: Row, turns: Turn[], enabled: boolean, write: boolean) {
  const [message, lift] = useState<Message>();
  const hold = useRef<{ timer: number; x: number; y: number }>(undefined);
  const clear = () => {
    clearTimeout(hold.current?.timer);
    hold.current = undefined;
  };
  useEffect(() => clear, []);
  useEffect(() => {
    if (enabled) return;
    clear();
    lift(undefined);
  }, [enabled]);
  const identify = (target: EventTarget): Message | undefined => {
    if (!enabled || !(target instanceof Element)) return;
    const article = target.closest<HTMLElement>('.turn');
    const turn = article && turns.find(({ id }) => id === article.dataset.turn);
    if (!turn || !target.closest('.bubble, [data-reply], [data-options]')) return;
    if (target.closest('.bubble') && turn.me?.text) return { text: turn.me.text, turn: turn.id };
    const id = target.closest<HTMLElement>('[data-reply]')?.dataset.reply;
    const reply = id ? turn.reply.find((line) => line.id === id)
      : [...turn.reply].reverse().find((line) => line.text);
    if (reply?.text) return { text: reply.text, turn: turn.id, reply: reply.id };
  };
  const input = {
    onContextMenu: (event: MouseEvent) => {
      if ((event.target as Element).closest('button, a, video')) return;
      const hit = identify(event.target);
      if (hit) { event.preventDefault(); clear(); lift(hit); }
    },
    onClick: (event: MouseEvent) => {
      if ((event.target as Element).closest('[data-options]')) lift(identify(event.target));
    },
    onKeyDown: (event: KeyboardEvent) => {
      if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
      const hit = identify(event.target);
      if (hit) { event.preventDefault(); lift(hit); }
    },
    onPointerDown: (event: PointerEvent) => {
      clear();
      if (!event.isPrimary || event.pointerType === 'mouse' || (event.target as Element).closest('button, a, video')) return;
      const target = event.target as Element;
      const hit = identify(target);
      if (!hit) return;
      hold.current = {
        x: event.clientX, y: event.clientY, timer: window.setTimeout(() => {
          hold.current = undefined;
          if (!target.isConnected) return;
          host.send({ t: 'haptic', kind: 'tap' });
          lift(hit);
        }, 480),
      };
    },
    onPointerMove: ({ clientX, clientY }: PointerEvent) => {
      if (hold.current && Math.hypot(clientX - hold.current.x, clientY - hold.current.y) > 9) clear();
    },
    onPointerUp: clear, onPointerCancel: clear, onScroll: clear,
  };
  const live = message && enabled && turns.some((one) => one.id === message.turn &&
    (message.reply ? one.reply.some((line) => line.id === message.reply && line.text === message.text) : one.me?.text === message.text));
  return {
    input: enabled ? input : undefined,
    menu: live && <Actions row={row} write={write} message={message} close={() => lift(undefined)} />,
  };
}
