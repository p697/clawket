import { useEffect, useId, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { Popup } from './elements';
import { unconfirmedSendLabel } from './copy';
import { draftSnippet } from './inbox';
import { truncateForPreview } from '../../mobile/src/chat/agentActivity';
import { outgoingText, type DeliveryReview, type Draft } from './outbox';

function CopyText({ text }: { text: string }) {
  const [status, report] = useState('');
  useEffect(() => {
    if (!status) return;
    const timer = setTimeout(() => report(''), 1600);
    return () => clearTimeout(timer);
  }, [status]);
  return (
    <button
      className="link copyPrevious"
      aria-live="polite"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          report('已复制');
        } catch {
          report('请手动复制');
        }
      }}
    >
      {status || '复制文字'}
    </button>
  );
}

export function QueuedDelivery({ text }: { text: string }) {
  const [open, show] = useState(false);
  const summary = useId();
  return (
    <>
      <div className="note queued" role="status">
        <button
          aria-label="已加入 Codex 原队列，查看原文"
          aria-describedby={summary}
          aria-haspopup="dialog"
          title="查看原文"
          onClick={() => show(true)}
        >
          <span className="queueText">
            已加入 Codex 原队列 · <span id={summary}>{truncateForPreview(draftSnippet(text, ''), 180)}</span>
          </span>
          <ChevronRight aria-hidden="true" />
        </button>
      </div>
      {open && (
        <Popup title="已加入 Codex 原队列" close={() => show(false)}>
          <pre className="queuedOriginal" tabIndex={0}>{text}</pre>
          <CopyText text={text} />
        </Popup>
      )}
    </>
  );
}

export function ReplacedDraft({
  draft,
  blocked,
  resolve,
}: {
  draft: Draft;
  blocked: boolean;
  resolve: (choice: 'use' | 'clear') => void;
}) {
  const [clearing, clear] = useState(false);
  return (
    <>
      <div className="note prior">
        <span role="status">对话已更换，请先核对草稿。</span>
        <div className="priorActions">
          <button disabled={blocked} onClick={() => resolve('use')}>
            继续使用草稿
          </button>
          <button disabled={blocked} aria-haspopup="dialog" onClick={() => clear(true)}>
            清除草稿
          </button>
        </div>
      </div>
      {clearing && (
        <Popup title="清除这份草稿？" close={() => clear(false)}>
          <p>草稿来自原来的对话，清除后无法恢复。</p>
          {(draft.text || draft.quote) && <pre>{outgoingText(draft)}</pre>}
          {draft.image && <p>含图片 · {draft.image.name || '附件'}</p>}
          <div className="actions">
            <button className="primary" onClick={() => clear(false)}>保留草稿</button>
            <button disabled={blocked} onClick={() => resolve('clear')}>确认清除</button>
          </div>
        </Popup>
      )}
    </>
  );
}

// The next draft is editable even while the prior receipt is unresolved.
// Checking a receipt never issues another write.
export function PendingDelivery({
  draft,
  reason,
  changed,
  blocked,
  busy,
  check,
  release,
  restore,
}: {
  draft: Draft;
  reason?: string;
  changed: boolean;
  blocked: boolean;
  busy: boolean;
  check: () => Promise<DeliveryReview>;
  release: () => void;
  restore: () => void;
}) {
  const [panel, show] = useState<'details' | 'removing'>();
  const [result, mark] = useState<DeliveryReview | 'checking'>();
  const unknown = draft.receipt === 'unknown';
  const origin = draft.queue ? '原队列' : '原对话';
  const unavailable = draft.queue
    ? '这里无法核对原队列，也不会重发。'
    : '对话已更换，不能在这里核对或重发原来的消息。';
  const checking = result === 'checking';
  const hasDraft = !!(draft.text || draft.image || draft.quote);
  const action = result && !checking ? '再次核对' : '核对上一条';
  const status = !unknown
    ? '上一条未发送'
    : checking
      ? '正在核对上一条…'
      : result === 'missing'
        ? '没查到回执，可能已送达'
        : result === 'unavailable'
          ? '暂时无法核对，请稍后再试'
          : `上一条${unconfirmedSendLabel}`;
  async function review() {
    if (changed || checking || blocked) return;
    mark('checking');
    mark(await check());
  }
  const feedback = (
    <span key={result} className="deliveryResult">
      {changed ? origin + (unknown ? '的消息待确认' : '的消息未发送') : status}
    </span>
  );
  const checkButton = (primary = false) => (
    <button
      className={primary ? 'primary' : undefined}
      aria-label={action}
      disabled={blocked || checking}
      onClick={review}
    >
      {checking ? <span className="spin" aria-hidden="true" /> : action}
    </button>
  );
  return (
    <>
      <div className="note prior">
        <span role="status">
          {feedback}
          {hasDraft && ' · 草稿暂不能发送'}
          {!changed && reason && <span className="deliveryReason">{reason}</span>}
        </span>
        <div className="priorActions">
          {!changed && unknown && checkButton()}
          {!changed && !unknown && !hasDraft && (
            <button disabled={busy} onClick={restore}>
              放回输入框
            </button>
          )}
          <button aria-haspopup="dialog" onClick={() => show('details')}>
            处理上一条 <ChevronRight aria-hidden="true" />
          </button>
        </div>
      </div>
      {panel === 'details' && (
        <Popup title="处理上一条消息" close={() => show(undefined)}>
          <p role="status">{feedback}</p>
          <pre>{draft.echo?.text}</pre>
          {draft.echo?.image && <p>含图片 · {draft.echo.image.name || '附件'}</p>}
          <CopyText text={draft.echo?.text || ''} />
          <p>
            {changed ? unavailable : unknown && '核对不会重发。'}
            {hasDraft
              ? '移除上一条暂存后，当前草稿会保留。'
              : unknown || changed
                ? '移除上一条暂存后，可发送新消息。'
                : '可以放回输入框继续编辑。'}
          </p>
          <div className="actions priorChoices">
            <button disabled={busy || checking} onClick={() => show('removing')}>
              移除上一条暂存
            </button>
            {changed ? null : unknown ? (
              checkButton(true)
            ) : !hasDraft ? (
              <button className="primary" disabled={busy} onClick={restore}>
                放回输入框
              </button>
            ) : null}
          </div>
        </Popup>
      )}
      {panel === 'removing' && (
        <Popup title="移除上一条暂存？" close={() => show(undefined)}>
          <p>只移除上一条的本地副本，移除后无法恢复。输入框里的草稿会保留，已送达的消息不会撤回。</p>
          <div className="actions">
            <button className="primary" onClick={() => show('details')}>
              保留暂存
            </button>
            <button disabled={busy || checking} onClick={release}>
              确认移除
            </button>
          </div>
        </Popup>
      )}
    </>
  );
}
