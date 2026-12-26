// Hand-rolled so the decision is identical under Node's WHATWG URL and React
// Native's regex URL shim, which does not parse non-http schemes the same way.
const SCHEME_RE = /^([a-z][a-z0-9+.-]*):/i;
const HTTP_URL_RE = /^https?:\/\/(?:[^@/?#]*@)?([^/?#:]+)(?::\d+)?(\/[^?#]*)?/i;
export const CLAWHUB_HOST_RE = /^(?:www\.)?clawhub\.ai$/i;
export function parseHttpUrl(url: string): Readonly<{ host: string; pathname: string }> | null {
  const match = HTTP_URL_RE.exec(url.trim());
  if (!match) return null;
  return { host: match[1], pathname: match[2] || '/' };
}

export type ClawHubNavigation = 'allow' | 'external' | 'block';

/**
 * Keeps the in-app page on ClawHub: other websites and handoff schemes open in
 * the system browser instead of trapping the user inside the page, and scheme
 * URLs the system cannot handle are dropped.
 */
export function resolveClawHubNavigation(url: string): ClawHubNavigation {
  const scheme = SCHEME_RE.exec(url.trim())?.[1]?.toLowerCase();
  switch (scheme) {
    case 'about':
    case 'blob':
    case 'data':
      return 'allow';
    case 'https':
    case 'http': {
      const parsed = parseHttpUrl(url);
      return parsed && CLAWHUB_HOST_RE.test(parsed.host) ? 'allow' : 'external';
    }
    case 'mailto':
    case 'tel':
    case 'sms':
      return 'external';
    default:
      return 'block';
  }
}


/** The bundled page has no reason to open phone numbers or SMS links. */
export function canOpenFromClient(url: string): boolean {
  if (/[\s\u0000-\u001f\u007f]/.test(url) || url.includes('\\')) return false;
  return /^mailto:.+/i.test(url) || parseHttpUrl(url) !== null;
}
