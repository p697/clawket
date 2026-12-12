import { useEffect, useState } from 'react';
import { Ellipsis } from 'lucide-react';
import { Popup } from './elements';
import type { Draft } from './outbox';

// The next draft is editable even while the prior receipt is unresolved.
// Checking a receipt never issues another write.
export function PendingDelivery({
  draft,
  blocked,
  busy,
  check,
  release,
  restore,
}: {
  draft: Draft;
  blocked: boolean;
  busy: boolean;
  check: () => Promise<void>;
  release: () => void;
  restore: () => void;
}) {
  const [details, show] = useState(false);
  const [checked, mark] = useState(false);
  const [copyStatus, copy] = useState('');
  const unknown = draft.receipt === 'unknown';
  useEffect(() => {
    if (!copyStatus) return;
    const timer = setTimeout(() => copy(''), 1600);
    return () => clearTimeout(timer);
  }, [copyStatus]);
  async function review() {
    show(false);
    await check();
    mark(true);
  }
  return (
    <>
      <div className="note prior" role="status">
        <span>{unknown ? (checked ? '请核对上一条的发送记录' : '上一条发送待确认') : '上一条未发送'}</span>
        {unknown && !blocked && <button onClick={review}>核对上一条</button>}
        {!unknown && !draft.text && !draft.image && (
          <button disabled={busy} onClick={restore}>
            放回输入框
          </button>
        )}
        <button aria-label="上一条消息的选项" title="上一条消息的选项" onClick={() => show(true)}>
          <Ellipsis />
        </button>
      </div>
      {details && (
        <Popup title={unknown ? '上一条发送待确认' : '上一条未发送'} close={() => show(false)}>
          <pre>{draft.echo?.text}</pre>
          {draft.echo?.image && <p>含图片 · {draft.echo.image.name || '附件'}</p>}
          <button
            className="link copyPrevious"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(draft.echo?.text || '');
                copy('已复制');
              } catch {
                copy('请手动复制');
              }
            }}
          >
            {copyStatus || '复制文字'}
          </button>
          <p>
            {unknown
              ? '这条消息可能已经送达。请先查看聊天记录，避免重复发送。'
              : '可以复制这条消息，或清空输入框后放回。'}
          </p>
          <p>关闭提示会移除这份暂存，保留当前草稿，不会重发。</p>
          <div className="actions">
            <button disabled={busy} onClick={release}>
              {draft.text || draft.image ? '保留草稿并关闭' : '关闭提示'}
            </button>
            {unknown ? (
              <button className="primary" disabled={blocked} onClick={review}>
                查看聊天记录
              </button>
            ) : !draft.text && !draft.image ? (
              <button className="primary" disabled={busy} onClick={restore}>
                放回输入框
              </button>
            ) : null}
          </div>
        </Popup>
      )}
    </>
  );
}
