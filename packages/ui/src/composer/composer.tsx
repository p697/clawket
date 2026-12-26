import { type Draft, type Route, scopedId } from '@clawket/inbox';
import { type KeyboardEvent, useLayoutEffect, useRef, useState } from 'react';
import { useCopy } from '../conversation/context';
import { say, t } from '../i18n/t';
import { Icon } from '../parts/icons';
import { Sheet } from '../parts/sheet';
import type { Shown } from '../store/conversations';
import { useShared, useStore } from '../store/hooks';
import type { Row } from '../store/merge';
import { Attach, Chosen } from './pictures';

function hint(route: Route, offline: boolean): string {
  if (offline) return t('conv.keepWriting');
  if (route.note) return say(route.note);
  switch (route.how) {
    case 'official': return t('conv.goesTo', { app: say(route.app) });
    case 'steer': return t('conv.seesNow');
    case 'wait':
    case 'no': return say(route.why);
    case 'handover': return route.cost === 'quit' ? t('conv.quitEvery') : say({ say: 'route.readOnly' });
    default: return '';
  }
}

interface Decision {
  route: string;
  draft: Draft;
  wait: boolean;
  elsewhere: number;
}

export function Composer({ row, conv, ready, latest }: { row: Row; conv: Shown; ready: boolean; latest(): void }) {
  const { key, source, item } = row;
  const { route, live, gone } = conv;
  const store = useStore();
  const draft = useShared((s) => s.drafts[key]);
  const elsewhere = useShared((s) => s.rows.find((r) => r.key === key)?.elsewhere ?? 0);
  const copy = useCopy();
  const [confirm, ask] = useState<Decision>();
  const [held, offer] = useState<string[]>([]);
  const [stopping, stop] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const text = draft?.text ?? '';
  const pics = draft?.pics ?? [];
  const takes = row.host.agents.find(({ id }) => id === item.agent)?.takes;
  const duplicate = route.how === 'no' && route.copy && row.host.can.create;
  const quit = route.how === 'handover' && route.cost === 'quit';
  const allowed = row.me?.write && !gone && (conv.old || (route.how === 'no' ? duplicate : route.how !== 'handover' || quit));
  const steering = route.how === 'steer' && !live?.there && !pics.length;
  const running = ready && live && !conv.ended && !live.there;
  const placeholder = t(steering ? 'conv.addHint' : item.state === 'ask' ? 'conv.replyHint' : 'conv.carryOnHint');
  const info = !row.me?.write ? say({ say: 'error.viewOnly' }) : hint(route, !ready);
  const hasText = !!text.trim() || !!pics.length;
  const blocked = !allowed || !ready || !hasText || !!(pics.length && route.textOnly);
  const waiting = conv.queued.filter((one) => one.state === 'held').map((one) => one.nonce);
  const release = held.filter((nonce) => waiting.includes(nonce));
  const requires = !!(duplicate || quit || elsewhere);

  useLayoutEffect(() => {
    const input = field.current;
    if (!input) return;
    input.style.height = 'auto';
    input.style.height = `${input.scrollHeight}px`;
  }, [text, allowed]);

  const send = async (wait: boolean) => {
    if (blocked || !draft || draft !== store.now().drafts[key] || store.now().openKey !== key) return;
    if (requires && !confirm) {
      ask({ route: JSON.stringify(route), draft, wait, elsewhere });
      return;
    }
    if (confirm) {
      ask(undefined);
      if (confirm.route !== JSON.stringify(route) || confirm.draft !== draft || confirm.elsewhere !== elsewhere) return;
    }
    const message = { text: text.trim(), pics };
    const result = duplicate
      ? store.create({ agent: scopedId(source.id, item.agent), from: key, ...message })
      : store.send(key, {
          ...message, ...(quit && { agree: 'quit' }),
          ...(route.how === 'steer' && { as: wait || !steering ? 'wait' : 'steer' }),
        });
    latest();
    const outcome = await result;
    if (store.now().openKey !== key || outcome.refused) return;
    if (duplicate && outcome.key) store.open(outcome.key);
    else if (!duplicate && waiting.length && outcome.key
      && !store.now().echoes[key]?.some((echo) => echo.state === 'unsure')
      && !store.now().convs[key]?.unsure.length) offer(waiting);
  };
  const releaseAll = async () => {
    offer([]);
    for (const nonce of release.reverse()) {
      const now = store.now();
      if (now.openKey !== key || !now.opened?.me?.write || now.opened.level !== 'open' || now.convs[key]?.old) break;
      if (now.convs[key]?.queued.some((one) => one.nonce === nonce && one.state === 'held')) {
        if (!await store.act(source.id, 'release', { key, nonce })) break;
      }
    }
  };
  const cancel = async () => {
    stop(true);
    try { await store.act(source.id, 'stop', { key }); } finally { stop(false); }
  };
  const enter = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
    // Virtual keyboards omit the physical key code. Keep their Return for a new line.
    if (!event.code && !event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    if (!event.repeat) void send(false);
  };
  const title = quit ? t('conv.quitTitle', { app: say(route.app) }) : duplicate ? t('conv.copyOn') : t('composer.send');
  const button = quit ? t('conv.quitGo') : duplicate ? t('conv.copyOn') : t('composer.send');
  return (
    <footer className="composer">
      {(gone ? !!draft : !!info) && <p className="hint" dir="auto">{gone ? t('conv.goneText') : info}</p>}
      {!allowed && text && (
        <button className="savedDraft" dir="auto" onClick={() => copy(text)}>{text}<Icon name="copy" size={16} /></button>
      )}
      {(allowed || running) && (
        <div className="writing">
          {allowed && pics.length > 0 && <>
            <Chosen pics={pics} remove={(index) => store.draft(key, { text, pics: pics.filter((_, i) => i !== index) })} />
            {route.textOnly && <p className="hint">{say(route.textOnly)}</p>}
          </>}
          <div className="composeLine">
            {allowed && <>
              {takes && !route.textOnly && <Attach id={key} takes={takes} />}
              <textarea ref={field} rows={1} dir="auto" aria-label={placeholder} placeholder={placeholder} value={text}
                onChange={(e) => store.draft(key, { text: e.target.value, ...(pics.length && { pics }) })} onKeyDown={enter} />
              {steering && hasText && (
                <button className="ib" disabled={blocked} aria-label={t('conv.sendAfter')} title={t('conv.sendAfter')} onClick={() => send(true)}>
                  <Icon name="wait" />
                </button>
              )}
            </>}
            {running && (
              <button className="ib stopTurn" aria-label={t('composer.stop')} title={t('composer.stop')} disabled={stopping} onClick={cancel}>
                <Icon name="stop" />
              </button>
            )}
            {allowed && (!running || hasText) && (
              <button className="ib sendMessage" disabled={blocked} aria-label={steering ? t('conv.sendNow') : button}
                title={steering ? t('conv.sendNow') : button} onMouseDown={(e) => e.preventDefault()} onClick={() => send(false)}>
                <Icon name="send" />
              </button>
            )}
          </div>
        </div>
      )}
      {confirm && (
        <Sheet title={title} close={() => ask(undefined)}>
          {(leave) => (
            <div className="sheetBody">
              {quit && <p>{t('conv.quitBody', { app: say(route.app) })}</p>}
              {duplicate && <p>{t('conv.copyWhy')}</p>}
              {!!elsewhere && <p>{t('conv.otherQueue')}</p>}
              <button className="wideBtn" disabled={blocked || confirm.draft !== draft || confirm.route !== JSON.stringify(route)
                || confirm.elsewhere !== elsewhere} onClick={() => send(confirm.wait)}>{button}</button>
              <button className="pill" onClick={leave}>{t('parts.cancel')}</button>
            </div>
          )}
        </Sheet>
      )}
      {ready && release.length > 0 && (
        <Sheet title={t('conv.heldNext', { count: release.length })} close={() => offer([])}>
          {(leave) => (
            <div className="sheetBody">
              <button className="wideBtn" onClick={releaseAll}>{t('conv.sendHeld')}</button>
              <button className="pill" onClick={leave}>{t('conv.keepHeld')}</button>
            </div>
          )}
        </Sheet>
      )}
    </footer>
  );
}
