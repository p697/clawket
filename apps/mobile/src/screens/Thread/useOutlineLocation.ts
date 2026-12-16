import { type RefObject, useCallback, useLayoutEffect, useRef, useState } from 'react';
import { AccessibilityInfo } from 'react-native';
import type { FlashListRef } from '@shopify/flash-list';
import { Space } from '../../theme/tokens';
import type { ViewportQaObserver } from './chatViewportQa';
import type { ThreadTimelineRow } from './model';
import { isOutlineTarget, type OutlineDestination } from './outline';

export type OutlineLocation = OutlineDestination & Readonly<{
  scope: string;
  onPosition: (top: number) => void;
}>;

type Options = {
  scope?: string;
  rows: readonly ThreadTimelineRow[];
  list: RefObject<FlashListRef<ThreadTimelineRow> | null>;
  clearance: number;
  reduceMotion: boolean;
  observe: ViewportQaObserver;
};

// FlashList may have recycled the target while the reader was in the sheet.
// Mount the original row first. Only the selected native text can refine the jump.
export function useOutlineLocation(options: Options) {
  const latest = useRef(options);
  latest.current = options;
  const active = useRef<(OutlineLocation & { moved?: boolean }) | null>(null);
  const [mark, setMark] = useState<OutlineLocation>();
  const quote = mark?.search?.quote;
  const valid = mark && mark.scope === options.scope && options.rows.some(row => isOutlineTarget(row, mark))
    && (!quote || options.rows.some(row => isOutlineTarget(row, quote)));
  const clear = useCallback(() => {
    if (!active.current) return;
    active.current = null;
    setMark(undefined);
  }, []);
  const onRead = useCallback(() => {
    const hit = active.current;
    if (!hit?.search?.quote || !hit.search.count) return clear();
    // Keep the way back while reading. Retire the pending measurement so
    // a delayed native layout cannot move the list under the reader's finger.
    if (!hit.moved) active.current = { ...hit, moved: true };
  }, [clear]);
  useLayoutEffect(() => {
    if (mark && !valid) clear();
  }, [clear, mark, valid]);
  useLayoutEffect(() => () => { active.current = null; }, []);

  const locate = useCallback((target: OutlineDestination, prepare: () => void) => {
    const { scope, list, rows, observe, reduceMotion, clearance } = latest.current;
    const view = list.current;
    const index = rows.findIndex(row => isOutlineTarget(row, target));
    const from = target.search?.quote;
    if (!view || !scope || index < 0 || (from && !rows.some(row => isOutlineTarget(row, from)))) return;
    if (target.search?.count === 0) {
      const notice = { ...target, scope, onPosition: () => {} };
      active.current = notice;
      setMark(notice);
      AccessibilityInfo.announceForAccessibility(target.label);
      return;
    }
    const reuse = target.end > 0 && active.current?.scope === scope && !active.current.moved
      && active.current.messageKey === target.messageKey && active.current.text === target.text;
    prepare();
    // Mount a deep target without scrolling past it and reversing direction.
    // Stepping inside the same mounted reply only moves to the new line.
    if (!reuse) observe({ kind: 'index_command', anchorIndex: index });
    const first = reuse ? undefined
      : view.scrollToIndex({ index, animated: !reduceMotion && target.start === 0, viewPosition: 0, viewOffset: -clearance });
    let measured = false;
    const next: OutlineLocation = { ...target, scope, onPosition(top) {
      if (measured || active.current !== next || !Number.isFinite(top)) return;
      measured = true;
      void Promise.resolve(first).then(() => {
        const current = latest.current;
        if (active.current !== next || scope !== current.scope || view !== current.list.current) return;
        // Leave short messages alone. For a deep hit keep a couple of lines of
        // context above it, including the section heading when it is nearby.
        const context = Space.xxl * 2;
        if (!reuse && top <= Math.max(context, view.getWindowSize().height - current.clearance - context)) return;
        const row = current.rows.findIndex(item => isOutlineTarget(item, target));
        if (row < 0) return;
        current.observe({ kind: 'index_command', anchorIndex: row });
        void view.scrollToIndex({ index: row, animated: !current.reduceMotion, viewPosition: 0,
          viewOffset: Math.max(0, top - context) - current.clearance });
      });
    } };
    active.current = next;
    setMark(next);
    AccessibilityInfo.announceForAccessibility(target.label);
  }, []);

  return { mark: valid ? mark : undefined, clear, onRead, locate };
}
