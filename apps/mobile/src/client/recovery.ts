export const HELLO_LIMIT_MS = 8_000;
const WINDOW_MS = 60_000;

/** Count deaths only in the foreground. Give a silent start or a crash loop one last fresh page. */
export class Recovery {
  private deaths: number[] = [];
  private lastTry = false;

  retry(now: number, cause: 'silent' | 'died'): boolean {
    this.deaths = this.deaths.filter((at) => now - at < WINDOW_MS);
    if (this.deaths.length === 0) this.lastTry = false;
    if (this.lastTry) return false;
    this.deaths.push(now);
    if (cause === 'silent' || this.deaths.length >= 3) this.lastTry = true;
    return true;
  }
}

export type PageInfo = { uri: string; root: string; provider?: string };

/** A native build can legitimately have no page, for example after switching off the QA flag. */
export function pageAvailable(page: PageInfo | null, os: string, version: number): page is PageInfo {
  if (!page?.root?.startsWith('file:///') || !page.root.endsWith('/') || page.uri !== page.root + 'index.html') return false;
  if (os === 'ios') return version >= 16.4;
  if (os !== 'android' || version < 26 || page.root !== 'file:///android_asset/client/') return false;
  const major = /^(\d+)\./.exec(page.provider ?? '')?.[1];
  return !!major && Number(major) >= 111;
}
