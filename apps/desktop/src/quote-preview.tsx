import { useState } from 'react';
import { Reply, Forward, X } from 'lucide-react';
import type { MessageQuote } from '../../mobile/src/chat/messageQuote';
import { Popup } from './elements';
import { MAX_MESSAGE_CHARS } from './model';
import { outgoingText } from './outbox';
import { t } from './copy';

export function QuotePreview({
  quote,
  note,
  onChange,
}: {
  quote: MessageQuote;
  note: string;
  onChange: (quote: MessageQuote | undefined, pointer?: boolean) => void;
}) {
  const [updated, edit] = useState<MessageQuote>();
  const excess = updated ? outgoingText({ text: note, quote: updated }).length - MAX_MESSAGE_CHARS : 0;
  return (
    <>
      <div className="quotePreview">
        <button
          aria-label="查看和编辑引用"
          aria-haspopup="dialog"
          className="quoteBody"
          data-source={quote.attribution ? '' : undefined}
          title={quote.attribution || '查看和编辑引用'}
          onClick={() => edit(quote)}
        >
          {quote.attribution ? <Forward /> : <Reply />}
          <span aria-live="polite">
            <strong>{quote.attribution || '引用回复'}</strong>
            <span dir="auto">{quote.text}</span>
          </span>
        </button>
        <button
          aria-label={t('Remove quote')}
          title={t('Remove quote')}
          className="remove"
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => onChange(undefined, event.detail > 0)}
        >
          <X />
        </button>
      </div>
      {updated && (
        <Popup title={t('Edit quote')} close={() => edit(undefined)}>
          {quote.attribution !== undefined && (
            <label className="quoteSource">
              来源说明
              <input
                type="text"
                dir="auto"
                placeholder="留空则不附来源"
                value={updated.attribution ?? ''}
                onChange={(event) => edit({ ...updated, attribution: event.target.value })}
              />
            </label>
          )}
          <textarea
            rows={7}
            dir="auto"
            aria-label="引用内容"
            value={updated.text}
            onChange={(event) => edit({ ...updated, text: event.target.value })}
          />
          {excess > 0 && <p role="status">请再缩短 {excess} 个字符。</p>}
          <div className="actions">
            <button onClick={() => edit(undefined)}>取消</button>
            <button
              className="primary"
              disabled={!updated.text.trim() || excess > 0}
              onClick={() => {
                edit(undefined);
                // An empty source is still editable if the author reopens a transfer.
                onChange({ text: updated.text, attribution: updated.attribution?.trim() });
              }}
            >
              完成
            </button>
          </div>
        </Popup>
      )}
    </>
  );
}
