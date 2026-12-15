import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Popup } from './elements';
import type { ExitRisk } from './outbox';

// Only the visitor's explicit exit goes through here. Expiry and revocation
// still retire the room (and any dialog it owns) without waiting for input.
export function EndAccess({ all, risks, leave }: {
  all?: boolean;
  risks: () => ExitRisk[];
  leave: () => void;
}) {
  const [confirming, confirm] = useState(false);
  const affected = confirming ? risks().filter(Boolean) : [];
  const drafts = affected.filter((item) => item !== 'pending').length;
  const pending = affected.some((item) => item !== 'draft');
  const label = all ? '结束全部访问' : '结束访问';
  useEffect(() => {
    if (confirming && !affected.length) confirm(false);
  }, [confirming, affected.length]);
  return (
    <>
      <button
        className={all ? 'wide' : undefined}
        onClick={() => risks().some(Boolean) ? confirm(true) : leave()}
      >
        {label}
      </button>
      {!!affected.length && createPortal(
        <Popup title={label + '？'} close={() => confirm(false)}>
          <p>
            {all ? '本页所有对话' : '这台电脑的网页对话'}
            {!!drafts && (all ? `和 ${drafts} 台电脑的草稿` : '和未发送的草稿')}会被清除。
            {pending && '还有消息待确认，已发出的消息不会撤回。'}
          </p>
          <div className="actions">
            <button onClick={() => confirm(false)}>取消</button>
            <button onClick={leave}>确认结束</button>
          </div>
        </Popup>,
        document.body,
      )}
    </>
  );
}
