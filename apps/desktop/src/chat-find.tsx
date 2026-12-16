import { useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, CornerDownLeft, Search, X } from 'lucide-react';
import { chatMatchPosition, MAX_CHAT_QUERY_LENGTH, stepChatMatch } from '../../mobile/src/chat/text-matches';
import { t } from './copy';
import { findInTimeline, type TextHit } from './visible-text';

export type QuoteLookup = { button: HTMLButtonElement; terms: string[]; top: number; away: boolean };
type Results = ReturnType<typeof findInTimeline> & { index: number; matched: string };
const sameHit = (a: TextHit | undefined, b: TextHit) => a?.node === b.node && a.offset === b.offset;

function markResults(hits: TextHit[], current: TextHit) {
  // CSS ranges leave Markdown, text selection and clipboard output intact.
  if (typeof CSS === 'undefined' || !('highlights' in CSS) || typeof Highlight === 'undefined') {
    current.bubble.classList.add('foundText');
    return () => current.bubble.classList.remove('foundText');
  }
  const others = new Highlight(...hits.filter((hit) => hit !== current).map((hit) => hit.range));
  const selected = new Highlight(current.range);
  CSS.highlights.set('ck-match', others);
  CSS.highlights.set('ck-current', selected);
  return () => {
    if (CSS.highlights.get('ck-current') === selected) CSS.highlights.delete('ck-current');
    if (CSS.highlights.get('ck-match') === others) CSS.highlights.delete('ck-match');
  };
}

export function ChatFind({
  area,
  initial,
  locate,
  release,
  close,
}: {
  area: HTMLElement;
  initial: string | QuoteLookup;
  locate: (range: Range) => void;
  release: () => void;
  close: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const quote = typeof initial === 'string' ? undefined : initial;
  const [query, change] = useState(typeof initial === 'string' ? initial : '');
  const [typed, search] = useState(query.trim());
  const term = quote?.terms[0] ?? typed;
  const [result, update] = useState<Results>({ hits: [], more: false, index: 0, matched: term });
  const { hits, more, index } = result;
  const hit = hits[index];
  const missing = quote ? t('No earlier match') : '无结果';
  const count = term && (hit ? chatMatchPosition(index, hits.length, more) : missing);
  const last = useRef<TextHit | undefined>(undefined);
  const composing = useRef(false);

  useLayoutEffect(() => {
    back.current?.focus({ preventScroll: true });
    input.current?.focus({ preventScroll: true });
    input.current?.select();
  }, [quote]);
  useLayoutEffect(() => {
    last.current = undefined;
    const refresh = (reset: boolean) => {
      let matched = term;
      let next = findInTimeline(area, term, quote?.button);
      if (!next.hits.length && quote?.terms[1]) {
        matched = quote.terms[1];
        next = findInTimeline(area, matched, quote.button);
      }
      update((prior) => {
        const previous = prior.hits[prior.index];
        const at = reset ? 0 : next.hits.findIndex((item) => sameHit(previous, item));
        return { ...next, matched, index: Math.max(0, at) };
      });
    };
    refresh(true);
    if (!term) return;
    // A new page or a settled response can change the result set. Do not move
    // the reader off the current match when something arrives beneath it.
    let timer = 0;
    const observer = new MutationObserver((changes) => {
      if (
        !changes.some(({ target, attributeName }) => {
          // A previously settled row may be reused for a resumed reply.
          // Drop its old matches when it starts streaming, and restore
          // them only after that same bubble settles again.
          if (attributeName === 'data-live') return true;
          const el = target instanceof Element ? target : target.parentElement;
          return (
            el === area || (el?.closest('article[data-at]') && !el.closest('[data-live],.codeBar,.delivery'))
          );
        })
      )
        return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => refresh(false), 100);
    });
    observer.observe(area, {
      childList: true,
      characterData: true,
      subtree: true,
      attributeFilter: ['data-live'],
    });
    return () => {
      release();
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, [area, term, quote]);

  useLayoutEffect(() => {
    if (!hit || !area.contains(hit.node)) {
      release();
      return;
    }
    const clear = markResults(hits, hit);
    if (sameHit(last.current, hit)) return clear;
    last.current = hit;
    // A match can be in the folded part of a long message of one's own.
    // Expand only that message using its existing local disclosure.
    const own = hit.node.parentElement?.closest('.said.folded');
    if (own && hit.range.getBoundingClientRect().bottom > own.getBoundingClientRect().bottom + 1) {
      hit.bubble.querySelector<HTMLButtonElement>(':scope > button.unfold')?.click();
    }
    const frame = requestAnimationFrame(() => {
      if (area.contains(hit.node)) locate(hit.range);
    });
    return () => {
      cancelAnimationFrame(frame);
      clear();
    };
  }, [area, hit, hits]);

  function step(direction: 1 | -1) {
    if (hits.length === 1) locate(hits[0].range);
    else if (hits.length) update({ ...result, index: stepChatMatch(index, direction, hits.length) });
  }
  return (
    <div
      className={quote ? 'chatFind earlier' : 'chatFind'}
      role="search"
      aria-label={quote ? t('Find quote in earlier messages') : '在当前对话中查找'}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.nativeEvent.isComposing && e.keyCode !== 229 && !composing.current) {
          e.preventDefault();
          e.stopPropagation();
          close();
        }
      }}
    >
      {quote && (
        <button ref={back} className="backToQuote" onClick={close} title={t('Back to quote') + '  Esc'}>
          <CornerDownLeft aria-hidden="true" />
          {t('Back to quote')}
        </button>
      )}
      <div className="search">
        {!quote && <Search />}
        {quote ? (
          <bdi title={result.matched}>{result.matched}</bdi>
        ) : (
          <input
            type="search"
            aria-label="查找已加载的消息"
            placeholder="查找消息"
            maxLength={MAX_CHAT_QUERY_LENGTH}
            ref={input}
            value={query}
            onChange={(e) => {
              change(e.currentTarget.value);
              if (!composing.current) search(e.currentTarget.value.trim());
            }}
            onCompositionStart={() => {
              composing.current = true;
            }}
            onCompositionEnd={(e) => {
              composing.current = false;
              search(e.currentTarget.value.trim());
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229 || composing.current) return;
              if (e.key === 'Enter') {
                e.preventDefault();
                step(e.shiftKey ? -1 : 1);
              }
            }}
          />
        )}
        <span
          role="status"
          aria-live="polite"
          aria-atomic="true"
          aria-label={hit ? count + '，' + hit.context : undefined}
        >
          {count}
        </span>
      </div>
      {(!quote || hits.length > 1) && (
        <>
          <button
            aria-label={t('Earlier match')}
            title={t('Earlier match') + (quote ? '' : '  Enter')}
            disabled={hits.length < 2}
            onClick={() => step(1)}
          >
            <ChevronUp />
          </button>
          <button
            aria-label={t('Later match')}
            title={t('Later match') + (quote ? '' : '  Shift + Enter')}
            disabled={hits.length < 2}
            onClick={() => step(-1)}
          >
            <ChevronDown />
          </button>
        </>
      )}
      {!quote && (
        <button className="endFind" aria-label={t('Close search')} title={t('Close search') + '  Esc'} onClick={close}>
          <X />
          <span>{t('Close search')}</span>
        </button>
      )}
    </div>
  );
}
