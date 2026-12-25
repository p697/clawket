import { createHash } from 'node:crypto';
import { closeSync, fstatSync, read as readFile, readSync, realpathSync, statSync, type Stats } from 'node:fs';
import { homedir } from 'node:os';
import { basename, resolve } from 'node:path';
import { promisify } from 'node:util';
import type { ChatMessage } from '@clawket/agent-protocol';
import {
  extensionOf, fileKind, mimeOf, Refused,
  type Bytes, type Desk, type FileGone, type Img, type Outgoing, type Params, type Result,
} from '@clawket/inbox';
import { destinationOf } from '@clawket/inbox/markdown';
import type { Attachment } from './backend';
import { filmSize, PICTURE_HEAD, pictureSize, type Dimensions } from './dimensions';
import type { Part } from './gate';
import type { Found } from './list';
import { mentionsOf } from './mentions';
import { openFile, openSafely } from './platform';
import { isSecret, type Places } from './secret-paths';
import type { Shelf } from './shelf';
import { codeOf } from './store/files';
import { Thumbs } from './thumbs';
import type { Uploads } from './uploads';

interface Kept {
  /** The conversation it belongs to. */
  key: string;
  img: Img;
}
/** A file on this computer, as it was when a conversation named it. */
interface OnDisk extends Kept {
  path: string;
  size: number;
  at: number;
  isFolder: boolean;
}
/** A file that a message carries in itself, or that its Agent or `uploads` keeps. */
interface Carried extends Kept {
  load(): Promise<Attachment | undefined>;
  /** Characters it holds in memory. */
  weight: number;
}
interface Opened {
  file: number;
  size: number;
  real: string;
}

export interface ShelfOptions {
  /** The engine's folder. */
  home: string;
  uploads: Uploads;
  /** For tests. */
  user?: string;
  thumbs?: Thumbs;
  open?: typeof openFile;
}

const MOST = 5_000;
/** What messages carry in themselves, and what has been read of the rest. */
const MOST_CARRIED = 64 * 1024 * 1024;
/** Keys are small. Whatever is larger is not searched for one. */
const KEY_BYTES = 1024 * 1024;
const KEY_HEAD = 4096;
const KEY = /-----BEGIN [A-Z ]*PRIVATE KEY/;
/** From here on a picture is worth making smaller. */
const LARGE = 400_000;
const WIDE = 1_600;
const ODD = /^(heic|heif|tiff?|bmp)$/;
const STILL = /^(gif|svg)$/;
/** Opening any other kind could run it. */
const OPENS = /^(pdf|html?|rtf|docx?|xlsx?|pptx?|pages|numbers|epub|txt|md|csv|json|log)$/;
/** An address of a web page looks like a path, too. Only of these it is worth saying that there is no file. */
const CLEARLY = /^(?:~[\\/]|[a-z]:[\\/]|\/(?:Users|Volumes|home|private|tmp|var|opt|mnt|Applications)\/)/i;

const readAt = promisify(readFile);
const refusal = (why: FileGone | 'notFile' | 'changed' | 'noCover' | 'unreadable' | 'other') => new Refused({ say: `file.${why}` });
const whyOf = (error: unknown): 'gone' | 'blocked' => (['EPERM', 'EACCES'].includes(codeOf(error)) ? 'blocked' : 'gone');
const idOf = (...parts: readonly unknown[]): string => createHash('sha256').update(JSON.stringify(parts)).digest('base64url').slice(0, 32);
const holdsKey = (head: Uint8Array): boolean => KEY.test(Buffer.from(head).toString('latin1'));

function real(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
}

/** The files of this computer. A ref says nothing by itself: it is a name for what is registered here, and every read checks all of it again. */
export class LocalShelf implements Shelf {
  private readonly kept = new Map<string, OnDisk | Carried>();
  /** Of everything in `kept`. */
  private weight = 0;
  /** What was carried and has just been read, because it is asked for piece by piece. */
  private readonly loaded = new Map<string, Promise<Attachment>>();
  private readonly looks = new Map<string, Dimensions & { isKey: boolean }>();
  private readonly user: string;
  private readonly places: Places;
  private readonly thumbs: Thumbs;

  constructor(private readonly options: ShelfOptions) {
    const { home, thumbs = new Thumbs(home), user = homedir() } = options;
    this.user = user;
    this.thumbs = thumbs;
    this.places = { platform: process.platform, homes: [user, real(user)], own: [home, real(home)] };
  }

  desk({ key, row }: Found): Desk {
    return {
      path: (address) => {
        const to = destinationOf(address);
        return to?.kind === 'file' ? to.path : undefined;
      },
      put: (path) => this.put(key, path, row.folder ?? this.user),
      prs: () => [],
      mentions: mentionsOf,
    };
  }

  /** `named` is a path as an Agent writes it: with `~`, a line or an anchor behind it, or from the folder it works in. */
  private put(key: string, named: string, folder: string): Img | undefined {
    // Another computer. Windows would sign in there to look.
    if (/^[\\/]{2}/.test(named) || named.includes('\0')) return undefined;
    const whole = named.replace(/^~(?=[\\/]|$)/, () => this.user);
    const ways = new Set([whole, whole.replace(/#[^\\/#]*$/, ''), whole.replace(/(?::\d+(?:-\d+)?){1,2}$/, '')].filter(Boolean));
    let gone: FileGone = 'gone';
    let last = whole;
    for (const way of ways) {
      const path = last = resolve(folder, way);
      try {
        const at = realpathSync.native(path);
        const stat = statSync(at);
        if (stat.isFile() || stat.isDirectory()) return this.register(key, path, at, stat);
      } catch (error) {
        if (whyOf(error) === 'blocked') gone = 'blocked';
      }
    }
    return CLEARLY.test(named) ? { name: basename(last), image: fileKind(last) === 'image', kind: fileKind(last), gone } : undefined;
  }

  private register(key: string, path: string, at: string, stat: Stats): Img {
    const name = basename(path);
    const kept = { key, path, size: stat.size, at: stat.mtimeMs, isFolder: stat.isDirectory() };
    const refuse = (gone: FileGone): Img => ({ name, image: false, gone });
    if (this.isSecret(path, at)) return refuse('secret');
    const ref = `f_${idOf(key, path, kept.size, kept.at)}`;
    if (kept.isFolder) return this.keep(ref, { ...kept, img: { ref, name, image: false, kind: 'folder' } });
    const kind = fileKind(name);
    const look = this.look(at, stat, kind);
    if (!look) return refuse('blocked');
    const { isKey, ...dimensions } = look;
    if (isKey) return refuse('secret');
    const extension = extensionOf(name);
    const isOdd = ODD.test(extension);
    const isLarge = isOdd || kept.size > LARGE || Math.max(dimensions.w ?? 0, dimensions.h ?? 0) > WIDE;
    // Only a Mac comes with programs that make a small one.
    const isSmall = process.platform === 'darwin' && (kind === 'video' || (kind === 'image' && !STILL.test(extension) && isLarge));
    return this.keep(ref, { ...kept, img: {
      ref, name, image: kind === 'image', kind, size: kept.size, ...dimensions,
      ...(isSmall ? { small: true } : {}), ...(isOdd ? { odd: true } : {}),
    } });
  }

  private isSecret(...paths: string[]): boolean {
    return paths.some((path) => isSecret(path, this.places));
  }

  private keep(ref: string, entry: OnDisk | Carried): Img {
    this.drop(ref);
    this.kept.set(ref, entry);
    this.weight += weightOf(entry);
    for (const [other, one] of this.kept) {
      if (other === ref || (this.kept.size <= MOST && this.weight <= MOST_CARRIED)) break;
      if (this.kept.size > MOST || weightOf(one) > 0) this.drop(other);
    }
    return entry.img;
  }

  private drop(ref: string): void {
    const entry = this.kept.get(ref);
    if (entry) this.weight -= weightOf(entry);
    this.kept.delete(ref);
  }

  /** Looks into the file once, for as long as it stays the same. Undefined: this computer does not let us. */
  private look(path: string, { blocks, mtimeMs, size }: Stats, kind: string): (Dimensions & { isKey: boolean }) | undefined {
    // It lies in the cloud, and reading it would wait for that. It is looked into when somebody opens it.
    if (process.platform === 'darwin' && blocks === 0 && size > 0) return { isKey: false };
    const id = idOf(path, size, mtimeMs);
    const known = this.looks.get(id);
    if (known) return known;
    const opened = openSafely(path);
    if (!opened) return undefined;
    try {
      const head = Buffer.alloc(Math.min(size, kind === 'image' ? PICTURE_HEAD : KEY_HEAD));
      const there = head.subarray(0, readSync(opened.fd, head, 0, head.length, 0));
      const look = {
        ...(kind === 'image' ? pictureSize(there) : kind === 'video' ? filmSize(opened.fd, size) : {}),
        isKey: size < KEY_BYTES && holdsKey(there.subarray(0, KEY_HEAD)),
      };
      if (this.looks.size >= MOST) this.looks.clear();
      this.looks.set(id, look);
      return look;
    } catch {
      return undefined;
    } finally {
      closeSync(opened.fd);
    }
  }

  carried(found: Found, { attachments, id }: ChatMessage): Img[] | undefined {
    const files = attachments?.flatMap((attachment, index) => this.attached(found, [id, index], attachment) ?? []);
    return files?.length ? files : undefined;
  }

  private attached(
    { key, lane: { backend }, row, session }: Found, place: [string, number], { artifactId, content, mimeType, name, uri }: NonNullable<ChatMessage['attachments']>[number],
  ): Img | undefined {
    const file = { name: name ?? '', mime: mimeType };
    if (artifactId !== undefined && backend.file) {
      const load = () => backend.file!(session, artifactId);
      return this.carry(key, `a_${idOf(key, artifactId)}`, file, { load, weight: 0 });
    }
    const inline = content ?? (uri?.startsWith('data:') ? uri : undefined);
    if (inline !== undefined) return this.inline(key, `m_${idOf(key, ...place, inline.length)}`, file, inline);
    const to = uri === undefined ? undefined : destinationOf(uri);
    if (to?.kind === 'file') return this.put(key, to.path, row.folder ?? this.user);
    return lost(file);
  }

  /** With `data:…;base64,` before it, or without. */
  private inline(key: string, ref: string, file: Omit<Attachment, 'data'>, text: string): Img {
    const data = text.startsWith('data:') ? text.slice(text.indexOf(',') + 1) : text;
    const load = async () => ({ ...file, data: Buffer.from(data, 'base64') });
    const size = Math.floor((data.length * 3) / 4) - (/={1,2}$/.exec(data)?.[0].length ?? 0);
    const head = file.mime.startsWith('image/') ? pictureSize(Buffer.from(data.slice(0, Math.ceil(PICTURE_HEAD / 3) * 4), 'base64')) : {};
    return this.carry(key, ref, file, { load, weight: data.length }, { size, ...head });
  }

  private carry(key: string, ref: string, file: Omit<Attachment, 'data'>, how: Pick<Carried, 'load' | 'weight'>, about: Pick<Img, 'size' | 'w' | 'h'> = {}): Img {
    return this.keep(ref, { key, ...how, img: { ref, ...faceOf(file), ...about } });
  }

  shown(key: string, device: string, file: Outgoing): Img {
    const { mime, name } = file;
    if ('data' in file) return this.inline(key, `o_${idOf(key, name, file.data)}`, { name, mime }, file.data);
    if (!('upload' in file)) return lost(file);
    const { uploads } = this.options;
    const size = uploads.size(device, file.upload);
    if (size === undefined) return lost(file);
    return this.carry(key, `u_${idOf(key, device, file.upload)}`, { name, mime }, { load: () => this.load(device, file), weight: 0 }, { size });
  }

  owner(ref: string): string | undefined {
    return this.kept.get(ref)?.key;
  }

  async read(ref: string, part: Part): Promise<Bytes> {
    const entry = this.kept.get(ref);
    if (!entry) throw refusal('gone');
    if ('load' in entry) {
      const { data, mime, name } = await this.carriedOf(ref, entry);
      return { data: part === 'small' ? data : data.subarray(part.at, part.at + part.n), mime, name, size: data.length };
    }
    return part === 'small' ? this.small(entry) : this.piece(entry, part);
  }

  private async piece(entry: OnDisk, { at, n }: Exclude<Part, 'small'>): Promise<Bytes> {
    const { file, size } = await this.open(entry);
    try {
      const data = Buffer.alloc(Math.max(0, Math.min(n, size - at)));
      let have = 0;
      for (let got = 1; have < data.length && got > 0; have += got) got = (await readAt(file, data, have, data.length - have, at + have)).bytesRead;
      const name = basename(entry.path);
      return { data: data.subarray(0, have), mime: mimeOf(name), name, size };
    } finally {
      closeSync(file);
    }
  }

  private async small(entry: OnDisk): Promise<Bytes> {
    const { kind } = entry.img;
    if (kind !== 'image' && kind !== 'video') throw refusal('unreadable');
    const { file, real: path } = await this.open(entry);
    closeSync(file);
    const data = await this.thumbs.of(idOf(path, entry.size, entry.at), path, kind);
    if (!data) throw refusal(kind === 'video' ? 'noCover' : 'unreadable');
    // Other programs have read it, by its path. What they made counts only if it is still the same file.
    closeSync((await this.open(entry)).file);
    return { data, mime: 'image/jpeg', name: basename(entry.path), size: data.length };
  }

  /** Everything is asked again: whether it is there, where it leads, whether it may be given, and whether it is the same. */
  private async open(entry: OnDisk): Promise<Opened> {
    const path = this.follow(entry);
    if (entry.isFolder) throw refusal('notFile');
    const opened = openSafely(path);
    if (!opened) throw refusal('blocked');
    const { fd: file, size } = opened;
    try {
      if (size !== entry.size || fstatSync(file).mtimeMs !== entry.at) throw refusal('changed');
      const head = Buffer.alloc(size < KEY_BYTES ? Math.min(size, KEY_HEAD) : 0);
      if (head.length > 0 && holdsKey(head.subarray(0, (await readAt(file, head, 0, head.length, 0)).bytesRead))) throw refusal('secret');
      return { file, size, real: path };
    } catch (error) {
      closeSync(file);
      throw error instanceof Refused ? error : refusal('blocked');
    }
  }

  private follow({ path }: OnDisk): string {
    let to: string;
    try {
      to = realpathSync.native(path);
    } catch (error) {
      throw refusal(whyOf(error));
    }
    if (this.isSecret(path, to)) throw refusal('secret');
    return to;
  }

  private carriedOf(ref: string, { load }: Carried): Promise<Attachment> {
    const known = this.loaded.get(ref);
    if (known) return known;
    const loading = load().then((found) => {
      if (!found) throw refusal('gone');
      return found;
    }, (error: unknown) => {
      throw error instanceof Refused && error.why.say.startsWith('file.') ? error : refusal('gone');
    });
    this.loaded.set(ref, loading);
    void this.makeRoom(ref, loading);
    return loading;
  }

  private async makeRoom(ref: string, loading: Promise<Attachment>): Promise<void> {
    try {
      await loading;
      let left = MOST_CARRIED;
      for (const [other, one] of [...this.loaded].reverse()) {
        left -= (await one).data.length;
        if (left < 0 && other !== ref) this.loaded.delete(other);
      }
    } catch {
      this.loaded.delete(ref);
    }
  }

  async show({ how, ref }: Params<'show'>): Promise<Result<'show'>> {
    const entry = this.kept.get(ref);
    if (!entry) throw refusal('gone');
    if ('load' in entry) throw refusal('notFile');
    const path = this.follow(entry);
    const kind = fileKind(path);
    const isSafe = !entry.isFolder && (OPENS.test(extensionOf(path)) || kind === 'image' || kind === 'video' || kind === 'audio');
    const way = how === 'open' && isSafe ? 'open' : 'find';
    const { open = openFile } = this.options;
    if (!(await open(path, way))) throw refusal('other');
    return { how: way };
  }

  take(device: string, params: Params<'upload'>): Result<'upload'> {
    return this.options.uploads.put(device, params);
  }

  async load(device: string, file: Outgoing): Promise<Attachment> {
    const { mime, name } = file;
    if ('data' in file) return { name, mime, data: Buffer.from(file.data, 'base64') };
    // A handle of the phone's shell means nothing here.
    if (!('upload' in file)) throw new Refused({ say: 'error.uploadGone' });
    return { name, mime, data: await this.options.uploads.load(device, file.upload) };
  }
}

const weightOf = (entry: OnDisk | Carried): number => ('weight' in entry ? entry.weight : 0);

function faceOf({ mime, name }: Omit<Attachment, 'data'>): Pick<Img, 'name' | 'image' | 'kind' | 'odd'> {
  const isImage = mime.startsWith('image/');
  return {
    ...(name ? { name } : {}), image: isImage, kind: isImage ? 'image' : fileKind(name),
    ...(ODD.test(mime.slice(6)) && isImage ? { odd: true } : {}),
  };
}
const lost = (file: Omit<Attachment, 'data'>): Img => ({ ...faceOf(file), gone: 'gone' });
