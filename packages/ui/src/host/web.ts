import { closestLanguage, type Answers, type AskHost, type Cancel, type FromHost, type ToHost, type HostCan, type HostState, type Look, type UiHost } from '@clawket/inbox';
import { destinationOf } from '@clawket/inbox/markdown';
import { NoAnswer } from './no-answer';

const CAN: HostCan = {
  voice: false, camera: false, library: false, files: false, folder: false, paste: false, scan: false, share: false,
  save: false, preview: false, poster: false, favorites: false, haptics: false, badge: false, classic: false,
  notify: 'no', pages: [],
};

/** A browser tab is its own shell. It keeps nothing between two visits. */
export function webHost(): UiHost {
  const dark = matchMedia('(prefers-color-scheme: dark)');
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const listeners = new Set<(message: FromHost) => void>();
  const look = (): Look => ({
    mode: 'system', scheme: dark.matches ? 'dark' : 'light', accent: 'mono', textScale: 1, chatFont: 1,
    bubble: { style: 'solid', opacity: 1 }, avatars: true, usage: false, reduceMotion: calm.matches,
    wallpaper: { kind: 'plain', blur: 0, dim: 0 },
  });
  const language = closestLanguage(navigator.language, CLAWKET_LANGUAGES.map(({ code }) => code));
  const state: HostState = {
    kind: 'web', os: 'web', form: 'window', device: '', version: '', language,
    rtl: CLAWKET_LANGUAGES.some(({ code, rtl }) => code === language && rtl === true),
    online: navigator.onLine, look: look(), insets: { top: 0, right: 0, bottom: 0, left: 0, keyboard: 0 },
    access: { full: true, canAdd: true, rules: [] }, can: CAN, links: [], sources: [], prefs: {},
  };
  const tell = (message: FromHost) => listeners.forEach((listener) => listener(message));
  const relook = () => {
    state.look = look();
    tell({ t: 'look', look: state.look });
  };
  const net = () => {
    state.online = navigator.onLine;
    tell({ t: 'net', online: state.online });
  };
  dark.addEventListener('change', relook);
  calm.addEventListener('change', relook);
  document.addEventListener('visibilitychange', () => tell({ t: 'active', on: document.visibilityState === 'visible' }));
  addEventListener('online', net);
  addEventListener('offline', net);
  return Object.assign(state, {
    send(message: ToHost) {
      if (message.t !== 'open') return;
      const target = destinationOf(message.url);
      if (target && target.kind !== 'file') window.open(target.url, '_blank', 'noopener,noreferrer');
    },
    on(listener: (message: FromHost) => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    async ask<K extends AskHost['t']>(request: Extract<AskHost, { t: K }>, cancel?: Cancel): Promise<Answers[K]> {
      if (cancel?.aborted) throw new NoAnswer('cancelled');
      const message: AskHost = request;
      if (message.t === 'copy' && navigator.clipboard?.writeText) {
        try { await navigator.clipboard.writeText(message.text); }
        catch { throw new NoAnswer('denied'); }
        return true as Answers[K];
      }
      throw new NoAnswer('unsupported');
    },
  });
}
