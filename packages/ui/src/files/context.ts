import { fileKind, fileSize, type Img, type Said } from '@clawket/inbox';
import { createContext, useContext, useEffect, useState } from 'react';
import { say, t } from '../i18n/t';
import { whyOf } from '../store/outbox';
import { type Copies, FAR, type Loaded } from './fetch';

export const fileName = (file: Img) => file.name || t('files.file');
export const kindOf = (file: Img) => file.kind ?? (file.image ? 'image' : fileKind(file.name ?? ''));
export const fileInfo = (file: Img, language: string) => file.size == null ? '' : fileSize(file.size, language);

export function problem(file: Img, language: string, far: boolean) {
  if (file.gone) return say({ say: `file.${file.gone}` });
  if (far && (file.size ?? 0) > FAR) return t('files.tooLarge', { size: fileInfo(file, language) });
  return '';
}

export interface Opened {
  list: Img[];
  index: number;
}
export const InConversation = createContext<{ copies: Copies; open(next: Opened): void } | undefined>(undefined);
export const InReply = createContext<Said['links']>(undefined);

/** Desktop streams from its own scheme. A file ref is never itself a URL. */
export function useFile(file: Img, request: 'small' | 'view' | 'text' | undefined) {
  const { copies } = useContext(InConversation) ?? {};
  const [state, set] = useState<{ loaded?: Loaded; error?: string; progress?: number }>({});
  const { ref, size, name } = file;
  const small = request === 'small';
  const stream = request === 'view' && ref && copies?.source.url?.(ref);
  const direct = stream && stream.startsWith('clawket-app://ui/media?') ? stream : undefined;
  useEffect(() => {
    if (!copies || !request || !ref || direct) return;
    let left = false;
    set({});
    const copy = copies.use(file, small, (progress) => { if (!left) set({ progress }); });
    void copy.loaded.then(
      (loaded) => { if (!left) set({ loaded }); },
      (error) => { if (!left) set({ error: say(whyOf(error)) }); },
    );
    return () => { left = true; copy.release(); };
  }, [copies, request, ref, size, name, direct]);
  return { ...state, url: direct ?? state.loaded?.url };
}
