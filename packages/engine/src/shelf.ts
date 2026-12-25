import type { ChatMessage } from '@clawket/agent-protocol';
import type { Bytes, Desk, Img, Outgoing, Params, Result } from '@clawket/inbox';
import type { Attachment } from './backend';
import type { Part } from './gate';
import type { Found } from './list';

/**
 * The files of conversations, and those on their way to one. Every file it hands out belongs to the conversation that
 * names it, and whoever may see that one may read it.
 */
export interface Shelf {
  /** For what the texts of a conversation name. */
  desk(found: Found): Desk;
  /** What a message carries. */
  carried(found: Found, message: ChatMessage): Img[] | undefined;
  /** A file that `device` sends with a message, for as long as that waits. */
  shown(key: string, device: string, file: Outgoing): Img;
  /** The conversation of a file. */
  owner(ref: string): string | undefined;
  /** Rejects with a `file.*` code. */
  read(ref: string, part: Part): Promise<Bytes>;
  /** On the screen of this computer. */
  show(params: Params<'show'>): Promise<Result<'show'>>;
  /** One part of a file that `device` sends. */
  take(device: string, params: Params<'upload'>): Result<'upload'>;
  /** Rejects with `error.uploadGone` when it is not there whole. */
  load(device: string, file: Outgoing): Promise<Attachment>;
}
