/** What a tap on an address in Agent text may do. Everything without a destination is plain text. */
export type Destination =
  | { kind: 'web' | 'mail'; url: string }
  /** A path on the computer, without percent codes. The source decides whether it may be read. */
  | { kind: 'file'; path: string };

const LONGEST = 2000;
/** `//host/…` and the Windows form `\\host\…`. A browser reads `\` like `/`. */
const OTHER_HOST = /^(?:\\|\/[/\\])/;
const CONTROL = /[\u0000-\u001f\u007f]/;

/** The one function that decides on addresses. The text is hostile: only what is listed here is let through. */
export function destinationOf(address: string): Destination | undefined {
  const url = address.trim();
  if (!url || url.length > LONGEST || CONTROL.test(url)) return undefined;
  if (/^https?:\/\/[^\s/?#\\]/i.test(url)) return { kind: 'web', url };
  if (/^mailto:[^\s@]+@[^\s@]/i.test(url)) return { kind: 'mail', url };
  const path = localPath(url);
  return path === undefined ? undefined : { kind: 'file', path };
}

function localPath(url: string): string | undefined {
  // A place in the page or a query.
  if (/^[#?]/.test(url) || OTHER_HOST.test(url)) return undefined;
  let path = url;
  if (/^file:/i.test(url)) {
    const own = /^file:(?:\/\/(?:localhost)?)?(\/(?![/\\]).*)$/i.exec(url)?.[1];
    if (!own) return undefined;
    // file:///C:/a is C:/a.
    path = own.replace(/^\/(?=[a-z]:[\\/])/i, '');
  } else if (/^[a-z][\w+.-]*:/i.test(url) && !/^[a-z]:[\\/]/i.test(url) && !/^[\w.-]+\.\w+:\d/.test(url)) {
    // Another scheme. `C:\a` and `main.ts:12` only look like one.
    return undefined;
  }
  try {
    path = decodeURIComponent(path);
  } catch {
    // The name itself holds a percent sign.
  }
  return CONTROL.test(path) || OTHER_HOST.test(path) ? undefined : path;
}
