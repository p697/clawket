import type { Text, UiHost } from '@clawket/inbox';
import { useEffect, useState } from 'react';
import { say, t } from '../i18n/t';
import { Count } from '../parts/count';

/** How long the cat is glad about an empty list. */
const GLAD_MS = 3_200;

/**
 * True for a moment after the last thing that waited was done. `isSure`: no computer is missing on which more waits.
 * `waited`: how much waits on all that cannot be asked. What goes there is no longer counted, but it is not done.
 */
export function useGlad(mine: number, waited: number, isSure: boolean): boolean {
  const [had, setHad] = useState({ mine, waited });
  const [glad, setGlad] = useState(false);
  if (had.mine !== mine || had.waited !== waited) {
    setHad({ mine, waited });
    if (had.mine !== mine) setGlad(mine === 0 && isSure && waited <= had.waited);
  }
  useEffect(() => {
    if (!glad) return;
    const timer = setTimeout(() => setGlad(false), GLAD_MS);
    return () => clearTimeout(timer);
  }, [glad]);
  return glad;
}

/** Whether this device has a network. The shell keeps `host.online`. */
export function useOnline(host: UiHost): boolean {
  const [online, setOnline] = useState(host.online);
  useEffect(() => host.on((message) => {
    if (message.t === 'net') setOnline(message.online);
  }), [host]);
  return online;
}

/** Whether the home of the shell lies above this page. */
export function useNested(host: UiHost): boolean {
  const [nested, setNested] = useState(!!host.nested);
  useEffect(() => host.on((message) => {
    if (message.t === 'nested') setNested(message.on);
  }), [host]);
  return nested;
}

/** How much waits for the user, or in its place why no computer is there. */
export function Title({ mine, away }: { mine: number; away?: Text }) {
  if (away !== undefined) return <h1 className="quiet" role="status"><span key="away">{say(away)}</span></h1>;
  const text = mine ? t('home.yourTurn', { count: mine }) : t('home.nothing');
  // Some languages write one and two as words.
  const [, before, number, after] = /^(\P{Nd}*)(\p{Nd}+)(.*)$/su.exec(text) ?? [undefined, text];
  return (
    <h1>
      <span key={mine ? 'some' : 'none'}>
        {before}
        {number && <Count n={mine} text={number} />}
        {after}
      </span>
    </h1>
  );
}
