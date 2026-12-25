import { connectionSource, isSay, type Delivered } from '@clawket/inbox';
import { sha256 } from 'js-sha256';
import { isClientEnabled } from '../config/public';
import type { PendingImage } from '../types/chat';
import type { QueuedMessage } from './messageQueue';

/** Where the unsettled messages of a connection are kept. `read` and `write` throw, the others never do. */
export interface SendDisk {
  read(source: string): string | null;
  write(source: string, text: string): void;
  /** Everything kept for this source. */
  remove(source: string): void;
  /** Copies an attachment, because the system may drop the picker's file at any time. */
  keep(source: string, name: string, image: PendingImage): Promise<void>;
  drop(source: string, name: string): void;
  names(source: string): string[];
  uriOf(source: string, name: string): string;
}

/**
 * What became of a message whose dispatch has begun, or that was withdrawn.
 * One without a record still waits in the queue or was never taken.
 */
export type SendRecord = Readonly<{
  session: string;
  state: 'started' | 'done' | 'closed';
  to?: Exclude<Delivered, 'waiting'>;
  /** Last change. */
  at: number;
  /** Kept while nobody can tell whether it arrived. Never holds the bytes of an attachment. */
  message?: QueuedMessage;
}>;

export type KeptSends = Readonly<{
  /** By session key. */
  queues: Map<string, readonly QueuedMessage[]>;
  /** By nonce, in the order of dispatch. */
  sends: Map<string, SendRecord>;
}>;

type Connection = {
  source: string;
  kept: KeptSends;
  /** False when its file could not be read or is newer than this app: then it is left as it is. */
  writable: boolean;
  /** Nonces the file itself shows as waiting. */
  waiting: ReadonlySet<string>;
  copied: Set<string>;
  /** Copies of an earlier process, with the conversation they belong to. */
  restored: Map<string, string>;
};

const VERSION = 1;
const SETTLED_FOR_MS = 24 * 60 * 60 * 1000;
const MAX_SETTLED = 2000;
const MAX_UNSURE = 20;

/**
 * The queue and the ledger of each connection, in one file, so that a message
 * can never be missing from both. Without a disk they live as long as the process.
 */
export class SendFiles {
  private readonly connections = new Map<string, Connection>();
  /** A late answer must not write a file nobody would ever open. Connection ids are not used twice. */
  private readonly removed = new Set<string>();

  constructor(private readonly disk: SendDisk | null = null) {}

  /** Change what it returns, then `save`. */
  of(connectionId: string): KeptSends {
    return this.open(connectionId).kept;
  }

  /** False when nothing was written. */
  save(connectionId: string): boolean {
    const connection = this.open(connectionId);
    prune(connection.kept.sends, Date.now());
    if (!this.disk || !connection.writable || this.removed.has(connectionId)) return false;
    const images = new Map<string, PendingImage>();
    const text = serialize(connection.kept, images);
    try {
      this.disk.write(connection.source, text);
    } catch {
      return false;
    }
    connection.waiting = noncesIn(connection.kept.queues);
    this.keepAttachments(this.disk, connection, images);
    return true;
  }

  /** True while a restart would bring this message back as one that never left. */
  showsWaiting(connectionId: string, nonce: string): boolean {
    return this.open(connectionId).waiting.has(nonce);
  }

  /** The conversation is gone, and with it whoever could still show a copy from an earlier process. */
  dropRestored(connectionId: string, session: string): void {
    const { source, restored } = this.open(connectionId);
    for (const [name, owner] of restored) {
      if (owner !== session) continue;
      restored.delete(name);
      this.disk?.drop(source, name);
    }
  }

  clear(connectionId: string): void {
    this.connections.get(connectionId)?.copied.clear();
    this.connections.delete(connectionId);
    this.removed.add(connectionId);
    this.disk?.remove(sourceOf(connectionId));
  }

  private open(connectionId: string): Connection {
    const known = this.connections.get(connectionId);
    if (known) return known;
    const connection: Connection = {
      source: sourceOf(connectionId),
      kept: { queues: new Map(), sends: new Map() },
      writable: true,
      waiting: new Set(),
      copied: new Set(),
      restored: new Map(),
    };
    this.connections.set(connectionId, connection);
    if (this.disk) this.restore(this.disk, connection);
    return connection;
  }

  /** The previous process has ended: nobody knows what became of a dispatch it had begun. */
  private restore(disk: SendDisk, connection: Connection): void {
    const { source, kept, restored } = connection;
    const onDisk = new Set(disk.names(source));
    let file: ReturnType<typeof parse>;
    try {
      file = parse(disk.read(source), (name, uri, session) => {
        if (!onDisk.has(name)) return uri;
        restored.set(name, session);
        return disk.uriOf(source, name);
      });
    } catch {
      connection.writable = false;
      return;
    }
    connection.waiting = noncesIn(file.queues);
    for (const [nonce, record] of file.sends) {
      kept.sends.set(nonce, record.state === 'started' ? { ...record, state: 'done', to: 'unsure' } : record);
    }
    for (const [session, items] of file.queues) {
      const waiting = items.filter(item => !item.nonce || !kept.sends.has(item.nonce));
      if (waiting.length) kept.queues.set(session, waiting);
    }
    for (const name of onDisk) if (!restored.has(name)) disk.drop(source, name);
  }

  private keepAttachments(disk: SendDisk, { source, copied, restored }: Connection, images: ReadonlyMap<string, PendingImage>): void {
    for (const name of copied) {
      if (images.has(name)) continue;
      copied.delete(name);
      disk.drop(source, name);
    }
    for (const [name, image] of images) {
      // A restored copy may be open in the composer by now, so it stays until the next start.
      if (copied.has(name) || restored.has(name)) continue;
      copied.add(name);
      void disk.keep(source, name, image).then(() => {
        if (!copied.has(name)) disk.drop(source, name);
      }, () => undefined);
    }
  }
}

const noncesIn = (queues: KeptSends['queues']): Set<string> =>
  new Set([...queues.values()].flat().flatMap(item => item.nonce ?? []));

const sourceOf = (connectionId: string): string => connectionSource(Uint8Array.from(sha256.array(connectionId)));

function prune(sends: Map<string, SendRecord>, now: number): void {
  const unsure = new Map<string, number>();
  let settled = 0;
  for (const [nonce, record] of [...sends].reverse()) {
    if (record.state === 'started') continue;
    if (record.message) {
      const newer = unsure.get(record.session) ?? 0;
      unsure.set(record.session, newer + 1);
      if (newer < MAX_UNSURE) continue;
      sends.set(nonce, { ...record, message: undefined });
    }
    settled += 1;
    if (settled > MAX_SETTLED || record.at < now - SETTLED_FOR_MS) sends.delete(nonce);
  }
}

function serialize({ queues, sends }: KeptSends, images: Map<string, PendingImage>): string {
  const message = ({ id, nonce, text, createdAt, skill, held, replaces, images: attached }: QueuedMessage) => ({
    id, nonce, text, at: createdAt, skill, held, replaces,
    files: attached.map((image, index) => {
      const name = copyName(id, index, image);
      images.set(name, image);
      const { uri, mimeType, fileName, width, height } = image;
      return { name, uri: uri.startsWith('data:') ? '' : uri, mimeType, fileName, width, height };
    }),
  });
  return JSON.stringify({
    v: VERSION,
    queues: [...queues].map(([session, items]) => ({ session, items: items.map(message) })),
    sends: [...sends].map(([nonce, record]) => ({ nonce, ...record, message: record.message && message(record.message) })),
  });
}

/** Keeps the file ending: iOS tells the type of a local picture by it. */
function copyName(id: string, index: number, image: PendingImage): string {
  const ending = [image.fileName, image.uri.split(/[?#]/, 1)[0], image.mimeType.replace('/', '.')]
    .flatMap(name => /\.([A-Za-z0-9]{1,8})$/.exec(name?.startsWith('data:') ? '' : name ?? '')?.[1] ?? [])[0];
  return `${id.replace(/[^A-Za-z0-9_-]/g, '_')}-${index}${ending ? `.${ending.toLowerCase()}` : ''}`;
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const list = (value: unknown): Json[] => Array.isArray(value) ? value.filter(isObject) : [];
const number = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) ? value : undefined;
const string = (value: unknown): string | undefined => typeof value === 'string' ? value : undefined;

/** A broken file starts over. Throws for one of a newer version, which this app must not replace. */
function parse(text: string | null, locate: (name: string, uri: string, session: string) => string): KeptSends {
  const kept: KeptSends = { queues: new Map(), sends: new Map() };
  let file: unknown;
  try {
    file = JSON.parse(text ?? 'null');
  } catch {
    return kept;
  }
  if (!isObject(file)) return kept;
  if (typeof file.v === 'number' && file.v > VERSION) throw new Error('Kept by a newer version');

  const readMessage = (value: unknown, session: string): QueuedMessage | undefined => {
    if (!isObject(value) || typeof value.id !== 'string' || typeof value.text !== 'string') return undefined;
    return {
      id: value.id,
      ...(typeof value.nonce === 'string' ? { nonce: value.nonce } : {}),
      text: value.text,
      createdAt: number(value.at) ?? Date.now(),
      ...(typeof value.skill === 'string' ? { skill: value.skill } : {}),
      ...(value.held === true || isSay(value.held) ? { held: value.held } : {}),
      ...(Array.isArray(value.replaces) ? { replaces: value.replaces.map(String) } : {}),
      images: list(value.files).flatMap(({ name, uri, mimeType, fileName, width, height }): PendingImage[] =>
        typeof name === 'string' && typeof mimeType === 'string' ? [{
          uri: locate(name, string(uri) ?? '', session), base64: '', mimeType,
          fileName: string(fileName), width: number(width), height: number(height),
        }] : []),
    };
  };
  for (const { session, items } of list(file.queues)) {
    if (typeof session === 'string') kept.queues.set(session, list(items).flatMap(item => readMessage(item, session) ?? []));
  }
  for (const { nonce, session, state, to, at, message } of list(file.sends)) {
    if (typeof nonce !== 'string' || typeof session !== 'string') continue;
    if (state !== 'started' && state !== 'done' && state !== 'closed') continue;
    kept.sends.set(nonce, {
      session, state, at: number(at) ?? 0, message: readMessage(message, session),
      ...(to === 'sent' || to === 'steered' || to === 'official' || to === 'unsure' ? { to } : {}),
    });
  }
  return kept;
}

let shared: SendFiles | null = null;

export function getSendFiles(): SendFiles {
  // Without the 4.0 interface nothing is written, and the disk is not even loaded.
  shared ??= new SendFiles(isClientEnabled() ? (require('./send-disk') as typeof import('./send-disk')).sendDisk : null);
  return shared;
}

/** Test seam: a new process on this disk. */
export function resetSendFiles(disk: SendDisk | null = null): void {
  shared = new SendFiles(disk);
}
