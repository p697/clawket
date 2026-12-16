import { useCallback, useState } from 'react';
import type { PendingImage } from '../types/chat';

export function useChatImagePreview(attachments?: readonly PendingImage[]) {
  const [source, setSource] = useState<readonly PendingImage[]>();
  const [previewVisible, setPreviewVisible] = useState(false);
  const [previewUris, setPreviewUris] = useState<string[]>([]);
  const [previewIndex, setPreviewIndex] = useState(0);

  const closePreview = useCallback(() => {
    setSource(undefined);
    setPreviewVisible(false);
    setPreviewIndex(0);
    setPreviewUris([]);
  }, []);

  const openPreview = useCallback((uris: string[], index: number, tray?: readonly PendingImage[]) => {
    if (!uris.length) return;

    setSource(tray);
    setPreviewUris(uris);
    setPreviewIndex(Math.max(0, Math.min(index, uris.length - 1)));
    setPreviewVisible(true);
  }, []);

  // Retire the full-size draft preview in the same render that hides its
  // tray. Received images are independent of the composer's permission.
  if (source && source !== attachments) closePreview();

  return {
    previewVisible,
    previewUris,
    previewIndex,
    setPreviewIndex,
    openPreview,
    closePreview,
  };
}
