import { type Draft, scopedId } from '@clawket/inbox';
import { useState } from 'react';
import { viewOnlyAsk } from '../conversation/ask-card';
import { useCopy } from '../conversation/context';
import { say, t } from '../i18n/t';
import { ConversationModel } from '../models/conversation-model';
import { PermissionButton } from '../models/permissions';
import { canChoose, needsConfirmation } from '../store/permissions';
import { Icon } from '../parts/icons';
import { Sheet } from '../parts/sheet';
import { MOST } from '../store/attachments';
import type { Shown } from '../store/conversations';
import { useShared, useStore } from '../store/hooks';
import type { Row } from '../store/merge';
import { useSkills } from './skills';
import { DraftInput } from './draft-input';
import { Attach, Chosen } from './pictures';

function hint({ route, asks }: Shown, offline: boolean): string {
  if (offline) return t('conv.keepWriting');
  if (route.note) return say(route.note);
  switch (route.how) {
    case 'official': return t('conv.goesTo', { app: say(route.app) });
    case 'steer': return t('conv.seesNow');
    case 'wait':
    case 'no':
      // The card already says where to answer. Do not ask a viewer to act here.
      if (typeof route.why !== 'string' && route.why.say === 'route.answerFirst' && asks.length && asks.every(viewOnlyAsk)) return '';
      return say(route.why);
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
  const text = draft?.text ?? '';
  const pics = draft?.pics ?? [];
  const seat = row.host.agents.find(({ id }) => id === item.agent);
  const takes = seat?.takes;
  const gated = needsConfirmation(route);
  const duplicate = !gated && route.how === 'no' && route.copy && row.host.can.create;
  const quit = route.how === 'handover' && route.cost === 'quit';
  const allowed = row.me?.write && !gone && (conv.old || (route.how === 'no' ? duplicate : route.how !== 'handover' || quit));
  const steering = route.how === 'steer' && !live?.there && !pics.length;
  const running = ready && live && !conv.ended && !live.there;
  const model = ready && !running && allowed && row.host.can.models && seat?.models === 'each' && (item.may ?? seat.may).includes('model');
  const permissions = ready && !live && !gated && canChoose(row, route);
  const placeholder = t(steering ? 'conv.addHint' : item.state === 'ask' ? 'conv.replyHint' : 'conv.carryOnHint');
  const info = !row.me?.write ? say({ say: 'error.viewOnly' }) : hint(conv, !ready);
  const skills = useSkills(key, text, ready && allowed && row.host.can.skills && route.how === 'send'
    ? { source: source.id, agent: item.agent, key } : undefined);
  const hasText = !!text.trim() || !!pics.length;
  const blocked = !allowed || !ready || !hasText || pics.length > MOST || !!(pics.length && route.textOnly);
  const waiting = conv.queued.filter((one) => one.state === 'held').map((one) => one.nonce);
  const release = held.filter((nonce) => waiting.includes(nonce));
  const requires = !!(duplicate || quit || elsewhere);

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
  const title = quit ? t('conv.quitTitle', { app: say(route.app) }) : duplicate ? t('conv.copyOn') : t('composer.send');
  const button = quit ? t('conv.quitGo') : duplicate ? t('conv.copyOn') : t('composer.send');
  return (
    <footer className="composer">
      {(gone ? !!draft : !!info) && <p className="hint" dir="auto">{gone ? t('conv.goneText') : info}</p>}
      {ready && gated && !live && <PermissionButton row={row} route={route} />}
      {!allowed && text && (
        <button className="savedDraft" dir="auto" onClick={() => copy(text)}>{text}<Icon name="copy" size={16} /></button>
      )}
      {(allowed || running) && (
        <div className="writing">
          {(model || permissions) && (
            <div className="composeChoices">
              {model && <ConversationModel row={row} />}
              {permissions && <PermissionButton row={row} route={route} />}
            </div>
          )}
          {allowed && pics.length > 0 && <>
            <Chosen pics={pics} remove={(index) => store.draft(key, { text, pics: pics.filter((_, i) => i !== index) })} />
            {pics.length > MOST && <p className="hint">{t('composer.six')}</p>}
            {route.textOnly && <p className="hint">{say(route.textOnly)}</p>}
          </>}
          {skills.menu}
          <div className="composeLine">
            {allowed && <>
              {takes && !route.textOnly && <Attach id={key} takes={takes} />}
              <DraftInput id={key} skills={skills} placeholder={placeholder} send={() => send(false)} />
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
