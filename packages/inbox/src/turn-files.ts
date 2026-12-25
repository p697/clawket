/* The files of a reply: handed over during the work, named in its text, or carried by the message. */
import type { ChatMessage } from '@clawket/agent-protocol';
import { fileKind, takeMedia } from './files';
import type { Img, Pr, Said } from './types';

/** What a text points to outside of code, in the order of its first mention. */
export interface Mentions {
  /** `drawn`: written as a picture, so it already stands in the text. */
  files: { path: string; drawn: boolean }[];
  /** Pull requests as `pullRequestId` writes them. */
  prs: string[];
}

/** What only a program on the Agent's computer can do. Without one, texts stay as they are. */
export interface Desk {
  /** The path an address in a text names. Undefined for web addresses and whatever else is no local file. */
  path(address: string): string | undefined;
  /** Registers a file. Undefined when the path cannot mean one; `gone` when it did and may not be opened. */
  put(path: string): Img | undefined;
  /** What is known of these pull requests by now. */
  prs(ids: string[]): Pr[];
  /** Reads the Markdown. It comes from outside because its parser is too large for a phone's 3.x source. */
  mentions(markdown: string): Mentions;
}

/** Clawket's own tool that hands files to the user. The engine serves it under these names. */
export const GIFT = { server: 'clawket', tool: 'send_files' } as const;

/** A tool call that hands files to the user: ours, or the one of the official desktop app. */
export const isGift = (name: string | undefined): boolean =>
  name === `mcp__${GIFT.server}__${GIFT.tool}` || /(^|__)SendUserFile$/.test(name ?? '');

export interface Gift {
  text: string;
  files: Img[];
}

const MOST_FILES = 40;

export function giftOf(tool: NonNullable<ChatMessage['tool']>, desk: Desk): Gift | undefined {
  let input = tool.input;
  if (typeof input === 'string') {
    try {
      input = JSON.parse(input);
    } catch {
      return undefined;
    }
  }
  const { files, caption } = (input ?? {}) as { files?: unknown; caption?: unknown };
  if (!Array.isArray(files)) return undefined;
  const given = files
    .filter((path): path is string => typeof path === 'string' && path.length > 0)
    .slice(0, MOST_FILES)
    .map((path): Img => desk.put(path) ?? {
      name: path.split(/[\\/]/).pop(),
      image: fileKind(path) === 'image',
      gone: 'gone',
    });
  return given.length ? { text: typeof caption === 'string' ? caption.trim() : '', files: given } : undefined;
}

/** What a turn has already shown, by ref and by name. */
export interface Shown {
  refs: Set<string>;
  names: Set<string>;
}
export function shownBy(gifts: readonly Gift[]): Shown {
  const files = gifts.flatMap((gift) => gift.files);
  const present = (values: (string | undefined)[]) => new Set(values.filter((value) => value !== undefined));
  return { refs: present(files.map((file) => file.ref)), names: present(files.map((file) => file.name)) };
}

/**
 * Bridges also attach every file whose name a text contains. A picture is worth showing anyway. Any other file
 * counts only when it was handed over or linked, and a desk sees that itself.
 */
export function carried(message: ChatMessage): ChatMessage {
  const attachments = message.attachments?.filter(
    ({ artifactId, mimeType }) => !artifactId?.startsWith('file_') || mimeType.startsWith('image/'),
  );
  return { ...message, attachments };
}

/** A text with everything it points to. Pictures and films stand below it, other files open from their link. */
export function withFiles(
  raw: string,
  own: readonly Img[] | undefined,
  desk: Desk,
  shown: Shown = { refs: new Set(), names: new Set() },
): Pick<Said, 'text' | 'files' | 'links' | 'prs'> {
  const files: Img[] = [];
  const links = new Map<string, Img>();
  const names = new Set(shown.names);
  const known = (file: Img) => {
    if (file.name !== undefined) names.add(file.name);
  };
  const text = takeMedia(raw, (address) => {
    const path = desk.path(address);
    const file = path === undefined ? undefined : desk.put(path);
    if (!file) return false;
    files.push(file);
    known(file);
    return true;
  });
  const mentions = desk.mentions(text);
  for (const { path, drawn } of mentions.files) {
    const file = desk.put(path);
    if (!file) continue;
    links.set(path, file);
    known(file);
    if (drawn || file.gone || (file.kind !== 'image' && file.kind !== 'video')) continue;
    if (file.ref !== undefined && (shown.refs.has(file.ref) || files.some((other) => other.ref === file.ref))) continue;
    files.push(file);
  }
  for (const file of own ?? []) if (file.name === undefined || !names.has(file.name)) files.push(file);
  const prs = mentions.prs.length ? desk.prs(mentions.prs) : [];
  return {
    text,
    ...(files.length ? { files } : {}),
    // As own properties, whatever a path is called.
    ...(links.size ? { links: Object.fromEntries(links) } : {}),
    ...(prs.length ? { prs } : {}),
  };
}
