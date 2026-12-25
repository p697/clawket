/**
 * Deep link URL parser for the `clawket://` scheme.
 *
 * Supported routes:
 *   clawket://agent?message=...&sessionKey=...
 *   clawket://session?key=...
 *   clawket://config
 *   clawket://connect?url=...&token=...
 *   clawket://pair?server=...&session=...&key=...
 *   https://registry.clawket.ai/pair/...#k=...
 */

import { parsePairingLink } from './pairing-session';

export type DeepLinkAction =
  | { type: 'agent'; message: string; sessionKey?: string }
  | { type: 'session'; key: string }
  | { type: 'widget'; action: 'chat' | 'voice' | 'skills' | 'camera' | 'photos' }
  | { type: 'config' }
  | { type: 'connect'; url: string; token?: string; password?: string }
  | { type: 'pair'; url: string };

// Anyone can write a link, and its text waits for the user to read and send it,
// so no character the composer does not draw may ride along. The exceptions
// change the visible character before them, and stay once each: emoji styles,
// emoji joined into one picture, keycaps, and the joiners that shape Arabic,
// the Indic scripts, Myanmar and Khmer.
const NOT_DRAWN = /[\p{Default_Ignorable_Code_Point}\u0000-\u0008\u000B-\u001F\u007F-\u009F\uFFF9-\uFFFB]/u;
const EMOJI = /\p{Extended_Pictographic}[\uFE0E\uFE0F]?\p{Emoji_Modifier}?/u;
const KEYCAP = /[0-9#*]\uFE0F(?=\u20E3)/u;
const SHAPED_LETTER = /[\u0600-\u061B\u061D-\u0DFF\u1000-\u109F\u1780-\u17B3\u17B6-\u17FF][\u200C\u200D]/u;
const KEPT_OR_NOT_DRAWN = new RegExp(
  `(${EMOJI.source}(?:\\u200D${EMOJI.source})*|${KEYCAP.source}|${SHAPED_LETTER.source})|${NOT_DRAWN.source}`,
  'gu',
);

function readableText(text: string): string {
  return text
    .replace(/\r\n?|[\u2028\u2029]/g, '\n')
    .replace(KEPT_OR_NOT_DRAWN, (_match, kept?: string) => kept ?? '')
    // A run of blank lines would push the rest below the visible composer.
    .replace(/\n(?:[^\S\n]*\n){2,}/g, '\n\n')
    .trim();
}

export function parseDeepLink(url: string): DeepLinkAction | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }

  if (parsePairingLink(url)) return { type: 'pair', url };
  if (parsed.protocol !== 'clawket:') return null;

  const route = parsed.hostname;
  const params = parsed.searchParams;

  switch (route) {
    case 'agent': {
      const message = readableText(params.get('message') ?? '');
      if (!message) return null;
      const sessionKey = params.get('sessionKey') ?? undefined;
      return { type: 'agent', message, sessionKey };
    }
    case 'session': {
      const key = params.get('key');
      if (!key) return null;
      return { type: 'session', key };
    }
    case 'widget': {
      const action = params.get('action');
      return action === 'chat' || action === 'voice' || action === 'skills' || action === 'camera' || action === 'photos' ? { type: 'widget', action } : null;
    }
    case 'config':
      return { type: 'config' };
    case 'connect': {
      const connectUrl = params.get('url');
      if (!connectUrl) return null;
      const token = params.get('token') ?? undefined;
      const password = params.get('password') ?? undefined;
      return { type: 'connect', url: connectUrl, token, password };
    }
    default:
      return null;
  }
}

export function isClawketHandledDeepLink(url: string): boolean {
  return parseDeepLink(url) !== null;
}
