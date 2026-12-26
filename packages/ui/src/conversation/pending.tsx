import type { Echo, Img, Queued, Text, Unsure } from '@clawket/inbox';
import { type ReactNode, useState } from 'react';
import { Chosen } from '../composer/pictures';
import { say, t } from '../i18n/t';
import { Icon } from '../parts/icons';
import type { Shown } from '../store/conversations';
import { NEW } from '../store/drafts';
import { shownBy } from '../store/echoes';
import { useShared, useStore } from '../store/hooks';
import type { Row } from '../store/merge';
import { useCopy } from './context';
import { Files } from '../files/files';

type Entry = Queued | Unsure | Echo;

function label(entry: Entry, agent: string): string {
  if (!('state' in entry)) return entry.received ? t('conv.unsureReceived', { agent }) : t('conv.unsure');
  switch (entry.state) {
    case 'sending': return t('conv.sending');
    case 'sent': return entry.to === 'waiting' ? t('conv.queued') : t(entry.to === 'steered' ? 'conv.seen' : 'conv.got', { agent });
    case 'waiting': return t('conv.queued');
    case 'held': return t('conv.held');
    case 'failed': return entry.why ? t('conv.notSentWhy', { why: say(entry.why) }) : t('conv.notSent');
    case 'unsure': return t('conv.unsure');
  }
}

function Message({ row, entry, ready, gone }: { row: Row; entry: Entry; ready: boolean; gone: boolean }) {
  const { nonce, text } = entry;
  const { key } = row;
  const state = 'state' in entry ? entry.state : 'unsure';
  const files: Img[] | undefined = 'pics' in entry ? entry.pics.map(({ name, mime }) => ({ name, image: mime.startsWith('image/') })) : entry.files;
  const editable = !files?.length || 'pics' in entry;
  const unsure = state === 'unsure';
  const waiting = state === 'held' || state === 'waiting';
  const why: Text | undefined = 'held' in entry ? entry.held : undefined;
  const store = useStore();
  const copy = useCopy();
  const [busy, set] = useState(false);
  const action = (fn: () => Promise<unknown>, children: ReactNode) => (
    <button className="pill" disabled={busy} onClick={async () => {
      set(true);
      try { await fn(); } finally { set(false); }
    }}>{children}</button>
  );
  return (
    <div className="me pending" data-state={state}>
      {'pics' in entry && entry.pics.length ? <Chosen pics={entry.pics} /> : <Files files={files} />}
      {text && <div className="bubble" dir="auto">{text}</div>}
      <p className={unsure || state === 'failed' ? 'note failed' : 'note'}>{label(entry, say(row.agentName))}</p>
      {'by' in entry && entry.by && <p className="note">{t('conv.from', { device: entry.by })}</p>}
      {why && <p className="note" dir="auto">{say(why)}</p>}
      {unsure && ready && <p className="note">{t('conv.unsureWhy')}</p>}
      {ready && (waiting || unsure || state === 'failed') && (
        <div className="answerButtons">
          {state === 'held' && action(() => store.act(row.source.id, 'release', { key, nonce }), t('conv.sendNow'))}
          {!waiting && editable && action(() => store.again(key, nonce), t('conv.sendAgain'))}
          {editable && action(() => store.edit(key, nonce), t(waiting ? 'conv.takeBack' : 'conv.edit'))}
          {action(() => store.discard(key, nonce), t(unsure ? 'conv.forget' : 'conv.remove'))}
        </div>
      )}
      {text && (gone || !editable) && (
        <button className="ib" aria-label={t('conv.copyReply')} onClick={() => copy(text)}><Icon name="copy" size={16} /></button>
      )}
    </div>
  );
}

export function Pending({ row, conv, ready }: { row: Row; conv: Shown; ready: boolean }) {
  const echoes = useShared((s) => s.echoes[row.key]);
  const copies = useShared((s) => s.echoes[NEW]);
  const entries: Entry[] = [...conv.queued, ...conv.unsure];
  if (echoes || copies) {
    const known = shownBy(conv);
    for (const echo of [...(echoes ?? []), ...(copies ?? []).filter((echo) => echo.create?.from === row.key)]) {
      if (!known.has(echo.nonce)) entries.push(echo);
    }
  }
  return entries.sort((a, b) => a.at - b.at).map((entry) =>
    <Message key={entry.nonce} entry={entry} row={row} gone={!!conv.gone} ready={ready} />);
}
