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

// Characters a composer does not draw. Anyone can write a link, and its text
// waits for the user to read and send it, so none may ride along unseen.
// Joiners, direction marks and emoji variation selectors stay: scripts need them.
const UNSEEN_CHARACTERS = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u00AD\u115F\u1160\u180E\u200B\u202A-\u202E\u2060-\u206F\u3164\uFEFF\uFFA0\uFFF9-\uFFFB\u{E0000}-\u{E0FFF}]/gu;

function readableText(text: string): string {
  return text
    .replace(/\r\n?|[\u2028\u2029]/g, '\n')
    .replace(UNSEEN_CHARACTERS, '')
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
