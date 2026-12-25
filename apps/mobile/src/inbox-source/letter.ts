import {
  isImageAttachmentMimeType,
  supportsPromptAttachment,
  unsentSlashCommand,
  type BackendKind,
  type Capabilities,
} from '@clawket/agent-protocol';
import type { Outgoing } from '@clawket/inbox';

import { buildPromptAttachments, extractSlashCommand, summarizeAttachmentFormats } from '../chat/chatControllerUtils';
import { createQueuedMessageId } from '../chat/messageQueue';
import type { Letter } from './queue';
import { refuse, UNSUPPORTED } from './refusals';
import type { SendReport } from './report';

const NONCE = /^[A-Za-z0-9_-]{16,64}$/;

export const nonceOf = (nonce: unknown): string => (
  typeof nonce === 'string' && NONCE.test(nonce) ? nonce : refuse(UNSUPPORTED));

/** Files the page can only name by a handle are read by the shell (see the module table in `inbox-source.md`). */
function imagesOf(files: readonly Outgoing[]): Letter['images'] {
  return files.map((file) => (
    'data' in file ? { uri: '', base64: file.data, mimeType: file.mime, fileName: file.name } : refuse(UNSUPPORTED)));
}

/** What the user wrote, as one message. */
export function readLetter(
  { files = [], skill, text }: { files?: readonly Outgoing[]; skill?: string; text: string },
  nonce: string,
  createdAt: number,
): Letter {
  const words = typeof text === 'string' ? text.trim() : '';
  if (!words && !files.length) return refuse({ say: 'error.empty' });
  return { id: createQueuedMessageId(createdAt), nonce, text: words, images: imagesOf(files), createdAt, ...(skill ? { skill } : {}) };
}

/** The attachments as the Agent gets them. Refuses what it does not take. */
export function attachmentsFor(images: Parameters<typeof buildPromptAttachments>[0], capabilities: Capabilities): ReturnType<typeof buildPromptAttachments> {
  const attachments = buildPromptAttachments(images);
  return attachments?.some((attachment) => !supportsPromptAttachment(capabilities, attachment)) ? refuse(UNSUPPORTED) : attachments;
}

/** A command only the native app carries out would reach the Agent as words. */
export function refuseCommand({ text }: Letter, backend: BackendKind, capabilities: Capabilities): void {
  if (unsentSlashCommand(text, backend, capabilities)) refuse(UNSUPPORTED);
}

export function reportTapped({ images, text }: Letter, backend: BackendKind, report: SendReport): void {
  const pictures = images.filter(({ mimeType }) => isImageAttachmentMimeType(mimeType)).length;
  report.chatSendTapped({
    backend,
    has_text: text.length > 0,
    text_length: text.length,
    attachment_count: images.length,
    image_count: pictures,
    file_count: images.length - pictures,
    attachment_formats: summarizeAttachmentFormats([...images]) ?? undefined,
    is_command: text.startsWith('/'),
    slash_command: extractSlashCommand(text) ?? undefined,
    session_key_present: true,
  });
}
