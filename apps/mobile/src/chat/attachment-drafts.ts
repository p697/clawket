import { AppState } from 'react-native';
import type { PendingImage } from '../types/chat';

// Only detached trays count against the shared budget. Active editors and
// submitted messages own their attachments independently of this cache.
const MAX_DRAFTS = 8;
const MAX_BASE64 = 40 * 1024 * 1024;
const LIFETIME = 15 * 60 * 1000;
type Tray = {
  images?: PendingImage[];
  size: number;
  expires: number;
  timer?: ReturnType<typeof setTimeout>;
};
const owners = new WeakMap<object, Map<string, Tray>>();
const retained = new Set<Tray>();
let warning: ReturnType<typeof AppState.addEventListener> | undefined;

function expire(tray: Tray) {
  clearTimeout(tray.timer);
  tray.timer = undefined;
  tray.images = undefined;
  retained.delete(tray);
  if (!retained.size) {
    warning?.remove();
    warning = undefined;
  }
}

// Neither a timer nor a retained tray points at an adapter, scope or screen.
function retain(tray: Tray) {
  if (tray.size > MAX_BASE64 || !tray.images?.every(image => image.base64)) {
    expire(tray);
    return;
  }
  let size = tray.size;
  for (const entry of retained) size += entry.size;
  for (const entry of retained) {
    if (retained.size < MAX_DRAFTS && size <= MAX_BASE64) break;
    size -= entry.size;
    expire(entry);
  }
  retained.add(tray);
  tray.timer = setTimeout(() => expire(tray), LIFETIME);
  warning ??= AppState.addEventListener('memoryWarning', () => retained.forEach(expire));
}

export function attachmentDrafts(owner: object) {
  let drafts = owners.get(owner);
  if (!drafts) {
    drafts = new Map();
    owners.set(owner, drafts);
  }
  return drafts;
}

type Drafts = ReturnType<typeof attachmentDrafts>;

/** A missing tray has no draft. A null one has expired and needs a visible explanation. */
export function readAttachmentDraft(drafts: Drafts | undefined, scope: string) {
  const tray = drafts?.get(scope);
  if (!tray) return;
  if (!tray.images || tray.expires <= Date.now()) return null;
  return tray.images.map(image => ({ ...image, restored: true }));
}

export function removeAttachmentDraft(drafts: Drafts, scope: string) {
  const tray = drafts.get(scope);
  if (tray) expire(tray);
  drafts.delete(scope);
}

export function leaveAttachmentDraft(drafts: Drafts, scope: string, images: PendingImage[]) {
  removeAttachmentDraft(drafts, scope);
  if (!images.length) return;
  // Bound expired notices too. Never evict another draft just to retain a notice.
  if (drafts.size >= MAX_DRAFTS) {
    for (const [key, entry] of drafts) {
      if (!entry.images) drafts.delete(key);
    }
  }
  const size = images.reduce((n, image) => n + image.base64.length, 0);
  const tray: Tray = { images, size, expires: Date.now() + LIFETIME };
  retain(tray);
  drafts.set(scope, tray);
}

// The system may already have discarded the picker's temporary file.
// Keep the original URI on the message and derive a preview only in memory.
export function pendingImagePreview(image: PendingImage) {
  return image.restored && image.base64 && !image.uri.startsWith('data:')
    ? `data:${image.mimeType};base64,${image.base64}`
    : image.uri;
}
