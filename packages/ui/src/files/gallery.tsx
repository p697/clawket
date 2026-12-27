import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { useChatHost } from '../conversation/context';
import { t } from '../i18n/t';
import { Icon } from '../parts/icons';
import { Sheet } from '../parts/sheet';
import type { Row } from '../store/merge';
import { fileName, InConversation, type Opened } from './context';
import { Copies } from './fetch';
import { Reader } from './reader';

function Gallery({ opened, close, owner }: { opened: Opened; close(): void; owner: boolean }) {
  const { list } = opened;
  const { rtl } = useChatHost();
  const [at, set] = useState(opened.index);
  const file = list[at];
  const touch = useRef<{ x: number; y: number }>(undefined);
  const frame = useRef<HTMLDivElement>(null);
  useEffect(() => frame.current?.focus({ preventScroll: true }), []);
  const turn = (delta: number) => set((index) => Math.max(0, Math.min(list.length - 1, index + delta)));
  return (
    <Sheet title={fileName(file)} close={close}>
      {() => (
        <div className="sheetBody fileReader" ref={frame} tabIndex={-1}
          onKeyDown={(event) => {
            if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') turn((event.key === 'ArrowLeft') === rtl ? 1 : -1);
          }}
          onTouchStart={(event) => {
            const first = event.touches[0];
            const zoom = (event.target as HTMLElement).closest('.widePhoto');
            touch.current = !zoom && event.touches.length === 1 ? { x: first.clientX, y: first.clientY } : undefined;
          }}
          onTouchEnd={(event) => {
            if (!touch.current) return;
            const dx = event.changedTouches[0].clientX - touch.current.x;
            const dy = event.changedTouches[0].clientY - touch.current.y;
            touch.current = undefined;
            if (Math.abs(dx) > Math.max(50, 1.4 * Math.abs(dy))) turn((dx > 0) === rtl ? 1 : -1);
          }}>
          <Reader key={at} file={file} owner={owner} />
          {list.length > 1 && (
            <div className="flip">
              <button className="ib" aria-label={t('files.previous')} disabled={at === 0} onClick={() => turn(-1)}><Icon name="back" /></button>
              <span dir="ltr">{at + 1} / {list.length}</span>
              <button className="ib" aria-label={t('files.next')} disabled={at + 1 === list.length} onClick={() => turn(1)}><Icon name="next" /></button>
            </div>
          )}
        </div>
      )}
    </Sheet>
  );
}

/** This value changes with the source and permission, not as a live reply grows. */
export function GalleryHost({ row, far, ready, children }: { row: Row; far: boolean; ready: boolean; children: ReactNode }) {
  const [opened, open] = useState<Opened>();
  const copies = useMemo(() => ready && row.host.can.files ? new Copies(row.source, far) : undefined,
    [ready, row.host.can.files, row.source, far]);
  const context = useMemo(() => copies ? { copies, open } : undefined, [copies]);
  useEffect(() => {
    open(undefined);
    return () => copies?.clear();
  }, [copies]);
  return (
    <InConversation value={context}>
      {children}
      {copies && opened && <Gallery opened={opened} owner={!!row.me?.owner} close={() => open(undefined)} />}
    </InConversation>
  );
}
