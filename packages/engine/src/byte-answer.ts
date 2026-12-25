import type { Bytes } from '@clawket/inbox';
import { RANGE_BYTES } from '@clawket/link/limits';

/** What a file or a part of it is answered with, over HTTP and to a page of the desktop app. */
export interface ByteAnswer {
  status: 200 | 206 | 416;
  headers: Record<string, string>;
  /** Rejects when the rest is not there any more. The answer is cut then, for a short one would look whole. */
  body: AsyncIterable<Uint8Array>;
}
type Range = { from: number; to?: number } | { last: number };

/** These draw or play. Anything else is a file to keep: opened, a page of an Agent could speak for Clawket. */
const SHOWN = /^(?:image|audio|video)\/[\w.+-]{1,64}$/;

/** One range of bytes. Anything else counts as none, and the whole file is a right answer to it. */
export function rangeOf(header: string | null | undefined): Range | undefined {
  const found = /^bytes=(\d{0,15})-(\d{0,15})$/.exec(header ?? '');
  if (!found || (!found[1] && !found[2])) return undefined;
  const [from, to] = [Number(found[1]), Number(found[2])];
  if (!found[1]) return { last: to };
  if (!found[2]) return { from };
  return to < from ? undefined : { from, to };
}

function about({ mime = '', name = '' }: Bytes): Record<string, string> {
  // Names and kinds come from files and Agents. Half a character in a name would throw.
  const written = encodeURIComponent(Buffer.from(name).toString()).replace(/['()*!]/g, (sign) => `%${sign.charCodeAt(0).toString(16)}`);
  return {
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    'content-type': /^[\w.+-]{1,64}\/[\w.+-]{1,128}$/.test(mime) ? mime : 'application/octet-stream',
    'content-disposition': `${SHOWN.test(mime) ? 'inline' : 'attachment'}; filename*=UTF-8''${written}`,
  };
}

/**
 * Reads piece by piece, so that each one is decided about where it is read and a long film fills no memory. Rejects as
 * `read` does when there is nothing to answer with.
 */
export async function answerBytes(header: string | null | undefined, small: boolean, read: (part: { at: number; n: number } | 'small') => Promise<Bytes>): Promise<ByteAnswer> {
  if (small) {
    const one = await read('small');
    return { status: 200, headers: { ...about(one), 'content-length': String(one.data.length) }, body: only(one.data) };
  }
  const range = rangeOf(header);
  const isEnd = range !== undefined && 'last' in range;
  const asked: { from: number; to?: number } = range && 'from' in range ? range : { from: 0 };
  const most = asked.to === undefined ? RANGE_BYTES : asked.to - asked.from + 1;
  const first = await read({ at: asked.from, n: isEnd ? 0 : Math.min(most, RANGE_BYTES) });
  const size = first.size ?? first.data.length;
  const from = isEnd ? Math.max(0, size - range.last) : asked.from;
  const to = Math.min(asked.to ?? size - 1, size - 1);
  if (range && from > to) return { status: 416, headers: { ...about({ data: first.data }), 'content-range': `bytes */${size}`, 'content-length': '0' }, body: only() };
  const pieces = async function* () {
    let piece: Uint8Array | undefined = isEnd ? undefined : first.data;
    for (let at = from; at <= to; piece = undefined) {
      const next: Uint8Array = piece?.length ? piece : (await read({ at, n: Math.min(to - at + 1, RANGE_BYTES) })).data;
      if (next.length === 0) throw new Error('The file ends early');
      yield next;
      at += next.length;
    }
  };
  return {
    status: range ? 206 : 200,
    headers: {
      ...about(first), 'accept-ranges': 'bytes', 'content-length': String(to - from + 1), ...(range ? { 'content-range': `bytes ${from}-${to}/${size}` } : {}),
    },
    body: pieces(),
  };
}

async function* only(...pieces: Uint8Array[]): AsyncGenerator<Uint8Array> {
  yield* pieces;
}
