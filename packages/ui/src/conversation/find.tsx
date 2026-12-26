import type { Turn } from '@clawket/inbox';
import { useState } from 'react';
import { t } from '../i18n/t';
import { Sheet } from '../parts/sheet';

function pick(turn: Turn, query: string): string {
  for (const text of [turn.me?.text, ...turn.reply.map((line) => line.text)]) {
    if (!text) continue;
    const at = text.toLowerCase().indexOf(query);
    if (at >= 0) return text.slice(Math.max(0, at - 28), at + Math.max(86, query.length));
  }
  return '';
}

/** With an empty query this is the outline, latest first. Only the local history is searched. */
export function Find({ turns, aim, close }: { turns: Turn[]; aim(id: string): void; close(): void }) {
  const [text, write] = useState('');
  const [limit, more] = useState(50);
  const query = text.toLowerCase().trim();
  const hits: { id: string; line: string }[] = [];
  for (let i = turns.length - 1; i >= 0 && hits.length <= limit; i--) {
    const line = pick(turns[i], query);
    if (line) hits.push({ id: turns[i].id, line });
  }
  return (
    <Sheet title={t('conv.find')} close={close}>
      {(leave) => (
        <div className="sheetBody finder">
          <input dir="auto" type="search" aria-label={t('conv.find')} placeholder={t('parts.search')}
            value={text} onChange={(e) => { write(e.target.value); more(50); }} />
          {!hits.length && <p>{t('parts.notFound', { text })}</p>}
          {hits.slice(0, limit).map(({ id, line }) => (
            <button key={id} dir="auto" onClick={() => { leave(); aim(id); }}>{line}</button>
          ))}
          {hits.length > limit && <button className="pill" onClick={() => more(limit + 50)}>{t('parts.more')}</button>}
        </div>
      )}
    </Sheet>
  );
}
