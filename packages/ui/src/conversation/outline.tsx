import { OUTLINE_MIN_MESSAGES, outlineEntries, readingReply, type Turn } from '@clawket/inbox';
import { bare } from '@clawket/inbox/markdown';
import { useMemo, useState } from 'react';
import { say, t } from '../i18n/t';
import { useLayer } from '../layers';
import { useWide } from '../layout';
import { Icon } from '../parts/icons';
import { Sheet } from '../parts/sheet';
import type { Match } from './matches';

export function hasOutline(turns: readonly Turn[]) {
  let messages = 0;
  for (const { me, reply } of turns) {
    if (me && !me.wait && /\S/.test(me.text) && ++messages >= OUTLINE_MIN_MESSAGES) return true;
    for (const line of reply) {
      if (/\S/.test(line.text) && (++messages >= OUTLINE_MIN_MESSAGES || readingReply(line.text))) return true;
    }
  }
  return false;
}

interface Destination {
  key: string;
  author?: string;
  title: string;
  id: string;
  reply?: string;
  chapter: number;
}

/** Index what is already visible, even offline, without keeping the whole history mounted. */
function destinations(turns: readonly Turn[], agent: string) {
  const list: Destination[] = [];
  for (const { me, id, reply } of turns) {
    const add = (text: string, author: string, line?: string) => {
      if (!/\S/.test(text)) return;
      let chapter = 0;
      const entries = outlineEntries(JSON.stringify([id, line]), text, author, line !== undefined);
      for (const entry of entries) {
        list.push({
          id, reply: line, title: entry.title, key: entry.key,
          author: entry.key === entry.messageKey ? author : undefined,
          chapter: entry.section === undefined ? -1 : chapter++,
        });
      }
    };
    if (me && !me.wait) add(me.text, say(me.from) || t('conv.you'));
    for (const line of reply) add(line.text, agent, line.id);
  }
  return list;
}

export function Outline({ turns, agent, aim, close }: {
  turns: readonly Turn[];
  agent: string;
  aim(id: string, hit: Match): void;
  close(): void;
}) {
  const wide = useWide();
  const [limit, expand] = useState(80);
  const [at, select] = useState<string>();
  const entries = useMemo(() => destinations(turns, agent), [turns, agent]);
  useLayer(close, { on: wide, view: 'find' });
  const label = t('conv.outline');
  const content = (
    <div className="chapters">
      {entries.slice(0, limit).map(({ key, id, reply, title, chapter, author }) => (
        <button key={key} data-chapter={chapter} aria-current={key === at ? true : undefined}
          onClick={() => {
            select(key);
            if (!wide) close();
            aim(id, { reply, chapter, line: { before: '', hit: '', after: '' } });
          }}>
          {author && <small dir="auto">{author}</small>}
          <span dir="auto">{reply === undefined ? title : bare(title, t('files.file')) || title}</span>
        </button>
      ))}
      {entries.length > limit && <button className="pill" onClick={() => expand(limit + 80)}>{t('parts.more')}</button>}
    </div>
  );
  return wide ? (
    <aside className="outlinePanel" aria-label={label}>
      <header><h2>{label}</h2><button className="ib" aria-label={t('parts.close')} onClick={close}><Icon name="x" /></button></header>
      {content}
    </aside>
  ) : <Sheet title={label} close={close}>{() => <div className="sheetBody">{content}</div>}</Sheet>;
}
