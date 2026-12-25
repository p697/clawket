import type { ChatMessage } from '@clawket/agent-protocol';
import type { Desk, Img, Outgoing } from '@clawket/inbox';
import type { Attachment } from './backend';
import type { Found } from './list';

/** The files of conversations, and those on their way to one. */
export interface Shelf {
  /** For what the texts of a conversation name. */
  desk(found: Found): Desk;
  /** What a message carries. */
  carried(found: Found, message: ChatMessage): Img[] | undefined;
  /** A file of a message that waits, for as long as it does. */
  shown(key: string, file: Outgoing): Img;
  /** Rejects with `error.uploadGone` when it is not there whole. */
  load(file: Outgoing): Promise<Attachment>;
}
