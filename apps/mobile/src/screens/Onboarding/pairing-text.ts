import type { BackendKind } from '@clawket/agent-protocol';
import { parsePairingLink } from '../../services/pairing-session';
import { resolvePairingServerBackend } from '../../services/relay-environment';
import { desktopKey } from '../../web-access/desktop-ticket';

/** What a pasted or typed text holds. `broken_link` was cut short on its way here. */
export type PairingText =
  | Readonly<{ kind: 'link'; url: string; backendKind?: BackendKind }>
  | Readonly<{ kind: 'code'; code: string; backendKind?: 'openclaw' | 'hermes' }>
  | Readonly<{ kind: 'desktop'; key: string }>
  | Readonly<{ kind: 'broken_link' }>;

const LINK = /(?:https:\/\/[^\s/]+\/pair\/|clawket:\/\/pair\b)[^\s<>"'`()[\]（）「」【】，。；！？]*/gi;
const TRAILING_MARKS = /[.,;:!?*_~]+$/;
const DIGITS = /(?<![A-Za-z0-9])(\d{3}[\s-]?\d{3})(?![A-Za-z0-9])/;
/** The Hermes alphabet, printed in capitals as `ABC-234`. */
const HERMES = '[A-HJ-KM-NP-TV-Z2-9]';
const HERMES_CODE = new RegExp(`^${HERMES}{6}$`);
const HERMES_IN_TEXT = new RegExp(`(?<![A-Za-z0-9])(${HERMES}{3}[ -]?${HERMES}{3})(?![A-Za-z0-9])`, 'g');
const CODE_LABEL = /(?:code|码|碼|コード|코드)[^A-Za-z0-9\n]{0,6}$/i;
const LEGACY_OPENCLAW_CODE = /^[A-HJ-KM-NP-TV-Z2-9]{12}$/;

export function compactCode(value: string): string {
  return value.toUpperCase().replace(/[\s-]/g, '');
}

/** A complete code, with the Agent its alphabet proves: only Hermes codes contain letters. */
export function readPairingCode(value: string): Extract<PairingText, { kind: 'code' }> | null {
  const code = compactCode(value);
  if (/^\d{6}$/.test(code)) return { kind: 'code', code };
  if (HERMES_CODE.test(code)) return { kind: 'code', code, backendKind: 'hermes' };
  return LEGACY_OPENCLAW_CODE.test(code) ? { kind: 'code', code, backendKind: 'openclaw' } : null;
}

/**
 * Finds the pairing link or code in whatever an assistant sent back, often a whole message. The link
 * wins: it names its Agent. A code is taken only when it stands on its own, so a word, a date or part
 * of an address never submits itself.
 */
export function readPairingText(text: string): PairingText | null {
  const ticket = desktopKey(text);
  if (ticket) return { kind: 'desktop', key: ticket };
  const whole = readPairingCode(text);
  if (whole) return whole;

  const links = text.match(LINK) ?? [];
  for (const match of links) {
    for (const url of [match, match.replace(TRAILING_MARKS, '')]) {
      const descriptor = parsePairingLink(url);
      if (descriptor) return { kind: 'link', url, backendKind: resolvePairingServerBackend(descriptor.serverUrl) };
    }
  }

  const rest = text.replace(/\S+:\/\/\S+/g, '\n');
  const digits = DIGITS.exec(rest);
  if (digits) return readPairingCode(digits[1]);
  for (const match of rest.matchAll(HERMES_IN_TEXT)) {
    // Capitals alone can be a word; a digit among them or a label before them makes it a code.
    if (/\d/.test(match[1]) || CODE_LABEL.test(rest.slice(0, match.index))) return readPairingCode(match[1]);
  }
  return links.length > 0 ? { kind: 'broken_link' } : null;
}
