/* How a row of the list stands, and whether it is the user's turn. */
import type { Text } from './say';
import type { Ask, Item, State } from './types';

/** What a source knows about how a conversation stands. */
export interface RowFacts {
  at: number;
  /** A live request that can be answered here. */
  ask?: Ask;
  /** The Agent waits for the user, but only its own program can take the answer. */
  asking?: { state: 'ask' | 'allow'; line: Text };
  /** The last run failed, and nothing newer has happened. */
  failed?: { line: Text; need?: Text };
  /** A run is known to be active. */
  running?: { line: Text };
  /** By the last complete reply. `idle`: the user has spoken since, or has stopped it. */
  verdict?: { state: 'ask' | 'stuck' | 'done' | 'idle'; line: Text; need?: Text };
  /** Shown where nothing better is known. It is never judged: it can be the user's own words, and it is cut. */
  preview?: Text;
  /** A schedule, a group or a channel. Only a request makes it the user's turn. */
  quiet?: true;
  /** `Host.since`. */
  since: number;
  /** Seen up to this time, or whether it was seen: 3.x keeps receipts, and `since` says nothing about those. */
  read: number | boolean;
  /** The user said that what happened up to this time needs no reply. */
  put: number;
}

type Standing = Pick<Item, 'state' | 'line' | 'unread' | 'mine' | 'need' | 'ask' | 'put'>;

const lineOf = (ask: Ask): Text => {
  if (ask.type === 'approval') return ask.title;
  const title = ask.fields[0]?.title || ask.message;
  return (typeof title === 'string' ? title.split('\n')[0] : title) || { say: 'ask.choose' };
};

function first(row: RowFacts, isNew: boolean): { state: State; line: Text; need?: Text } {
  const { ask, asking, failed, preview = '', running, verdict } = row;
  if (ask) return { state: ask.type === 'question' ? 'ask' : 'allow', line: lineOf(ask) };
  if (asking) return asking;
  if (failed) return { state: 'stuck', ...failed };
  if (running) return { state: 'run', line: running.line };
  if (verdict) return { ...verdict, line: verdict.line || preview };
  return { state: isNew ? 'done' : 'idle', line: preview };
}

/** The one order of the contract ("How a row is derived"): the first that fits decides, on every source. */
export function standOf(row: RowFacts): Standing {
  const { ask, asking, at, put, quiet, read, since } = row;
  const isNew = typeof read === 'boolean' ? !read : at > since && at > read;
  const { state, line, need } = first(row, isNew);
  const isAsked = ask !== undefined || asking !== undefined;
  // A request keeps the Agent waiting, whatever the user said about the conversation before.
  const isPut = put >= at && !isAsked;
  const waits = state === 'ask' || state === 'allow' || state === 'stuck';
  return {
    state,
    line,
    unread: isNew && state !== 'run' && state !== 'idle',
    mine: waits && !isPut && (isAsked || (at > since && !quiet)),
    ...(need && need !== line ? { need } : {}),
    ...(ask ? { ask: ask.id } : {}),
    ...(isPut ? { put: true } : {}),
  };
}
