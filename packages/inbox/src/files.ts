/* Files an Agent hands over or mentions: what kind they are, and how its text names them. */
import { nextFence } from './markdown-fence';
import type { Say } from './say';
import type { Img } from './types';

export type FileKind = NonNullable<Img['kind']>;

const MIME: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  heic: 'image/heic',
  heif: 'image/heif',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
  aac: 'audio/aac',
  pdf: 'application/pdf',
};
const TEXT =
  /^(txt|md|markdown|csv|tsv|json|jsonl|log|ya?ml|toml|xml|ts|tsx|js|jsx|mjs|cjs|py|rb|go|rs|swift|kt|java|c|h|cpp|m|mm|cs|php|sql|css|scss|less|diff|patch|srt|vtt|gradle|vue|svelte)$/;

export const extensionOf = (name: string): string => /\.(\w+)$/.exec(name)?.[1]!.toLowerCase() ?? '';

export function mimeOf(name: string): string {
  const ext = extensionOf(name);
  if (Object.hasOwn(MIME, ext)) return MIME[ext]!;
  return TEXT.test(ext) ? 'text/plain' : 'application/octet-stream';
}

/** By its name. A folder is known only to who can look. */
export function fileKind(name: string): FileKind {
  const kind = mimeOf(name).split('/')[0];
  return kind === 'image' || kind === 'video' || kind === 'audio' || kind === 'text' ? kind : 'doc';
}

const UNITS = ['byte', 'kilobyte', 'megabyte', 'gigabyte'] as const;

/** "26 MB" in the user's language. */
export function fileSize(bytes: number, language: string): string {
  const step = bytes < 1e3 ? 0 : bytes < 1e6 ? 1 : bytes < 1e9 ? 2 : 3;
  const value = bytes / 1000 ** step;
  return new Intl.NumberFormat(language, {
    style: 'unit',
    unit: UNITS[step],
    unitDisplay: step ? 'short' : 'long',
    maximumFractionDigits: step > 1 && value < 10 ? 1 : 0,
  }).format(value);
}

/** What a row says of a reply that only handed over files. */
export function filesSent(names: readonly string[]): Say | undefined {
  if (!names.length) return undefined;
  const all = (kind: FileKind) => names.every((name) => fileKind(name) === kind);
  const say = all('image') ? 'file.sentImages' : all('video') ? 'file.sentVideos' : 'file.sentFiles';
  return { say, with: { count: names.length } };
}

const FENCE = /^\s*(`{3,}|~{3,})([^\n]*)$/;
const MEDIA = /^\s*MEDIA:\s*([^\r\n]+?)\s*$/;

/**
 * OpenClaw hands a file over with a line of its own, `MEDIA:` and where the file is. `read` gives what stands in
 * its place, or undefined to leave the line out. An example inside code is no such line.
 */
function mapMedia(text: string, read: (address: string, line: string) => string | undefined): string {
  if (!/^\s*MEDIA:/m.test(text)) return text;
  let fence = '';
  return text
    .split('\n')
    .flatMap((line) => {
      const mark = FENCE.exec(line);
      if (mark) fence = nextFence(fence, mark[1]!, mark[2]!);
      const address = mark || fence ? undefined : MEDIA.exec(line)?.[1];
      return address === undefined ? line : (read(address, line) ?? []);
    })
    .join('\n');
}

const DELIVERED = /^(?:\/|\.\/|~\/|https?:\/\/)\S/;

/** For the 3.x clients, which get the file itself as an attachment. Any other address is left as it was written. */
export const stripOpenClawMediaDirectives = (text: string): string =>
  mapMedia(text, (address, line) => (DELIVERED.test(address) ? undefined : line));

/**
 * The text without the lines whose file `take` accepts. A web address names no file of that computer, so it stays
 * as an address to open.
 */
export function takeMedia(text: string, take: (address: string) => boolean): string {
  const taken = mapMedia(text, (quoted, line) => {
    const address = quoted.replace(/^[`"'<]|[`"'>]$/g, '');
    if (take(address)) return undefined;
    return /^https?:\/\//i.test(address) ? address : line;
  });
  return taken === text ? text : taken.replace(/\n{3,}/g, '\n\n').trim();
}

const PULL_REQUEST = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)(?:[/?#].*)?$/;

/** `owner/name#12` of a GitHub pull request's address. */
export function pullRequestId(address: string): string | undefined {
  const match = PULL_REQUEST.exec(address);
  return match ? `${match[1]}/${match[2]}#${Number(match[3])}` : undefined;
}

export function imagePayloadMimeType(base64: string): string | undefined {
  // Inspect at most 12 bytes without requiring a runtime base64 global.
  // A provider may retain its original MIME after export.
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let header = '';
  let buffer = 0;
  let bits = 0;
  for (let index = 0; index < Math.min(base64.length, 16); index += 1) {
    const char = base64[index]!;
    if (char === '=') break;
    const value = alphabet.indexOf(char);
    if (value < 0) return undefined;
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      header += String.fromCharCode((buffer >> bits) & 0xff);
    }
  }
  if (header.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  if (header.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png';
  if (header.startsWith('GIF87a') || header.startsWith('GIF89a')) return 'image/gif';
  if (header.startsWith('RIFF') && header.slice(8, 12) === 'WEBP') return 'image/webp';
  return undefined;
}
