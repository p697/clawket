import { formatConversationExport } from '@clawket/inbox';
import { useLayoutEffect, useRef, useState } from 'react';
import { save } from '../files/save';
import { NoAnswer } from '../host/no-answer';
import { say, t } from '../i18n/t';
import { Sheet } from '../parts/sheet';
import { useStore } from '../store/hooks';
import type { Row } from '../store/merge';
import { whyOf } from '../store/outbox';
import { exportOf } from '../store/transcript';
import { useChatHost } from './context';

function explain(error: unknown) {
  if (error instanceof Error) {
    if (error.message === 'export_changed') return t('conv.exportChanged');
    if (error.message === 'export_running') return t('conv.exportWait');
    if (error.message === 'export_too_large') return t('conv.exportLarge');
  }
  return say(error instanceof NoAnswer && error.why ? error.why : whyOf(error));
}

export function Export({ row, close }: { row: Row; close(): void }) {
  const host = useChatHost();
  const store = useStore();
  const [failure, fail] = useState<string>();
  const [busy, wait] = useState(false);
  const pending = useRef<AbortController | undefined>(undefined);
  useLayoutEffect(() => () => pending.current?.abort(), []);
  const cancel = () => { pending.current?.abort(); close(); };
  const write = async (format: 'markdown' | 'json') => {
    if (pending.current) return;
    const task = pending.current = new AbortController();
    fail(undefined);
    wait(true);
    try {
      const { result, check } = await exportOf(store, row, task.signal);
      const json = format === 'json';
      const text = formatConversationExport(result, format, { user: t('conv.authorUser'), assistant: t('conv.authorAssistant') });
      const blob = new Blob([text], { type: json ? 'application/json' : 'text/markdown' });
      const name = `Clawket-${new Date().toISOString().slice(0, 10)}.${json ? 'json' : 'md'}`;
      const url = host.kind === 'phone' ? '' : URL.createObjectURL(blob);
      try {
        await save(host, name, { url, blob }, host.kind === 'phone' && !host.can.save ? 'share' : 'save', check);
      } finally {
        if (url) setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
      if (!task.signal.aborted) close();
    } catch (error) {
      if (task.signal.aborted || (error instanceof NoAnswer && error.code === 'cancelled')) return;
      fail(explain(error));
    } finally {
      pending.current = undefined;
      if (!task.signal.aborted) wait(false);
    }
  };
  return (
    <Sheet title={t('conv.export')} close={cancel}>
      {() => (
        <div className="sheetBody choices">
          <p className="help"><bdi>{say(row.item.title)}</bdi> · {t('conv.exportContents')}</p>
          {failure && <p role="alert">{failure}</p>}
          {busy && <p className="help" role="status">{t('home.reading')}</p>}
          <button className="choiceRow" data-export="markdown" disabled={busy} onClick={() => write('markdown')}>Markdown</button>
          <button className="choiceRow" data-export="json" disabled={busy} onClick={() => write('json')}>JSON</button>
          <button className="pill" onClick={cancel}>{t('parts.cancel')}</button>
        </div>
      )}
    </Sheet>
  );
}
