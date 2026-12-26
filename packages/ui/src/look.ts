import type { UiHost } from '@clawket/inbox';

const SIDES = { '--sat': 'top', '--sar': 'right', '--sab': 'bottom', '--sal': 'left', '--keyboard': 'keyboard' } as const;

/**
 * Keeps the root element true to what the shell says about colors, text size, motion and covered edges.
 * Styles read these attributes and variables. They never ask the browser, which does not know what the
 * user chose in the app, and use no `env()`, which an Android shell that takes the insets leaves at 0.
 */
export function wear(host: UiHost): () => void {
  const root = document.documentElement;
  const dress = () => {
    root.dataset.theme = host.look.scheme;
    const { chat, wallpaper, bubble } = host.look;
    root.toggleAttribute('data-chat-surface', !!chat && (wallpaper.kind !== 'plain' || bubble.style !== 'solid'));
    root.style.setProperty('--chat-mine', chat?.outgoing ?? '');
    root.style.setProperty('--chat-ink', chat?.ink ?? '');
    root.style.setProperty('--chat-reply', chat?.incoming ?? '');
    root.style.setProperty('--chat-edge', chat ? `${chat.stroke}px solid ${chat.edge}` : '');
    root.toggleAttribute('data-calm', host.look.reduceMotion);
    root.style.setProperty('--text-scale', String(host.look.textScale));
    root.style.setProperty('--chat-scale', String(host.look.chatFont));
    for (const [name, side] of Object.entries(SIDES)) root.style.setProperty(name, `${host.insets[side]}px`);
  };
  dress();
  return host.on((message) => {
    if (message.t === 'look' || message.t === 'insets') dress();
  });
}

/** The user wants nothing to move. Styles read `data-calm`; this is for what a script moves. */
export const isCalm = (): boolean => document.documentElement.hasAttribute('data-calm');
/** 1, and -1 where a line runs from right to left. Styles have it as `--dir`. */
export const direction = (): 1 | -1 => (document.documentElement.dir === 'rtl' ? -1 : 1);
