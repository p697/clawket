import { useCallback, useMemo, useState, useRef, useLayoutEffect, type SetStateAction } from 'react';
import * as ImagePicker from 'expo-image-picker';
import { PendingImage } from '../types/chat';
import { attachmentDrafts, leaveAttachmentDraft, readAttachmentDraft, removeAttachmentDraft } from '../chat/attachment-drafts';

const DEFAULT_MAX_IMAGES = 6;

function imagePayloadMimeType(base64: string): string | undefined {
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

export function useChatImagePicker(maxImages = DEFAULT_MAX_IMAGES, scope = '', owner?: object) {
  const drafts = owner && scope ? attachmentDrafts(owner) : undefined;
  const begin = () => {
    const restored = readAttachmentDraft(drafts, scope);
    const images: PendingImage[] = restored ?? [];
    return { scope, drafts, generation: { images }, images, expired: restored === null };
  };
  const [stored, updatePendingImages] = useState(begin);
  let entry = stored;
  if (entry.scope !== scope || entry.drafts !== drafts) {
    // Retire before the new conversation renders its tray. Re-entering the
    // same scope creates a new generation, so old A→B→A callbacks stay retired.
    entry = begin();
    updatePendingImages(entry);
  }
  const generation = entry.generation;
  const currentGeneration = useRef<object | null>(generation);
  currentGeneration.current = generation;
  useLayoutEffect(() => {
    currentGeneration.current = generation;
    if (drafts) removeAttachmentDraft(drafts, scope);
    return () => {
      if (currentGeneration.current === generation) currentGeneration.current = null;
      if (drafts) leaveAttachmentDraft(drafts, scope, generation.images);
    };
  }, [drafts, generation, scope]);
  // Menu actions, pastes and picker completions can share one React batch.
  // Reserve the whole edit against the latest tray before releasing its queue item.
  const tray = useRef(entry);
  if (tray.current.generation !== generation) tray.current = entry;
  const isCurrentAttachmentScope = useCallback((expected?: readonly PendingImage[]) =>
    currentGeneration.current === generation && (!expected || expected === tray.current.images), [generation]);
  const setPendingImages = useCallback((next: SetStateAction<PendingImage[]>) => {
    if (!isCurrentAttachmentScope()) return;
    const previous = tray.current;
    if (previous.generation !== generation) return;
    const updated = { ...previous, images: typeof next === 'function' ? next(previous.images) : next, expired: false };
    // A send, removal or paste can be followed by navigation in this same batch.
    generation.images = updated.images;
    tray.current = updated;
    updatePendingImages(current => current.generation === generation ? updated : current);
  }, [generation, isCurrentAttachmentScope]);
  const prependIfFits = useCallback((images: readonly PendingImage[]) => {
    if (!isCurrentAttachmentScope() || tray.current.images.length + images.length > maxImages) return false;
    setPendingImages(previous => [...images, ...previous]);
    return true;
  }, [isCurrentAttachmentScope, maxImages, setPendingImages]);
  const pendingImages = entry.images;

  const pickImage = useCallback(async () => {
    if (!isCurrentAttachmentScope() || pendingImages.length >= maxImages) return;

    const remaining = maxImages - pendingImages.length;
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsMultipleSelection: true,
      selectionLimit: remaining,
      quality: 0.8,
      base64: true,
      exif: false,
    });

    if (!isCurrentAttachmentScope()) return;
    if (!result.canceled && result.assets.length > 0) {
      const newImages = result.assets
        .filter((asset) => asset.base64)
        .map((asset) => ({
          uri: asset.uri,
          base64: asset.base64!,
          mimeType: imagePayloadMimeType(asset.base64!) ?? asset.mimeType ?? 'image/jpeg',
          width: asset.width,
          height: asset.height,
        }));
      setPendingImages((prev) => [...prev, ...newImages].slice(0, maxImages));
    }
  }, [maxImages, pendingImages.length, isCurrentAttachmentScope, setPendingImages]);

  /**
   * Attaches photos already on disk (the Add sheet's recent-photo picks) with
   * the same JPEG quality the system picker path uses, so HEIC originals
   * become the format the backends accept.
   */
  const attachLocalImages = useCallback(async (uris: readonly string[]) => {
    const remaining = maxImages - pendingImages.length;
    if (!isCurrentAttachmentScope() || remaining <= 0 || uris.length === 0) return;
    const ImageManipulator = await import('expo-image-manipulator');
    if (!isCurrentAttachmentScope()) return;
    const next: PendingImage[] = [];
    for (const uri of uris.slice(0, remaining)) {
      try {
        const result = await ImageManipulator.manipulateAsync(uri, [], {
          base64: true,
          compress: 0.8,
          format: ImageManipulator.SaveFormat.JPEG,
        });
        if (!isCurrentAttachmentScope()) return;
        if (!result.base64) continue;
        next.push({
          uri: result.uri,
          base64: result.base64,
          mimeType: 'image/jpeg',
          width: result.width,
          height: result.height,
        });
      } catch {
        /* skip unreadable photo */
      }
    }
    if (next.length === 0 || !isCurrentAttachmentScope()) return;
    setPendingImages((prev) => [...prev, ...next].slice(0, maxImages));
  }, [maxImages, pendingImages.length, isCurrentAttachmentScope, setPendingImages]);

  const clearPendingImages = useCallback(() => setPendingImages([]), [setPendingImages]);
  const dismissExpired = useCallback(() => {
    if (tray.current.expired) clearPendingImages();
  }, [clearPendingImages]);

  const removePendingImage = useCallback((index: number) => {
    setPendingImages((prev) => prev.filter((_, i) => i !== index));
  }, [setPendingImages]);

  const canAddMoreImages = useMemo(() => pendingImages.length < maxImages, [maxImages, pendingImages.length, scope]);

  return {
    pendingImages,
    dismissExpiredAttachments: entry.expired ? dismissExpired : undefined,
    pickImage,
    attachLocalImages,
    clearPendingImages,
    removePendingImage,
    canAddMoreImages,
    maxImages,
    setPendingImages,
    prependIfFits,
    isCurrentAttachmentScope,
  };
}
