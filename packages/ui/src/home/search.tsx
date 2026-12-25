import { type KeyboardEvent, useEffect, useRef } from 'react';
import { listed, t } from '../i18n/t';
import { useLayer } from '../layers';
import { Icon } from '../parts/icons';
import type { Found } from './find';

/** Stands in the place of the tabs. Escape clears the words first and ends the search second. */
export function SearchBar({ words, change, enter, close }: { words: string; change: (words: string) => void; enter: () => void; close: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  useLayer(close, { view: 'find' });
  useEffect(() => input.current?.focus({ preventScroll: true }), []);
  const hear = (event: KeyboardEvent) => {
    // Enter and Escape of an input method choose a word.
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Enter') enter();
    if (event.key === 'Escape' && words) {
      event.preventDefault();
      change('');
    }
  };
  return (
    <div className="find" role="search">
      <label>
        <Icon name="search" size={18} />
        <input
          ref={input}
          value={words}
          dir="auto"
          placeholder={t('home.searchChats')}
          aria-label={t('home.searchChats')}
          enterKeyHint="search"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          onChange={(event) => change(event.target.value)}
          onKeyDown={hear}
        />
      </label>
      <button onClick={close}>{t('parts.cancel')}</button>
    </div>
  );
}

/** Before a word is typed: what was searched for before, and the way to what the user keeps. */
export function SearchStart({ searches, choose, clear, favorites }: {
  searches: readonly string[];
  choose: (words: string) => void;
  clear: () => void;
  /** Where the shell has a page for them. */
  favorites?: () => void;
}) {
  return (
    <>
      {favorites && <button className="line" onClick={favorites}><Icon name="star" size={18} />{t('home.favorites')}</button>}
      {searches.length > 0 && (
        <h3>
          <span>{t('home.recent')}</span>
          <button onClick={clear}>{t('home.clearRecent')}</button>
        </h3>
      )}
      {searches.map((one) => <button key={one} className="line" onClick={() => choose(one)}><Icon name="search" size={18} /><span dir="auto">{one}</span></button>)}
    </>
  );
}

/** What the results do not hold. */
export function SearchEnd({ found: { missed, waiting } }: { found: Found }) {
  if (waiting) return <p className="offline" role="status">{t('home.searching')}</p>;
  return missed.length ? <p className="offline" role="status">{t('home.notSearched', { names: listed(missed) })}</p> : null;
}
