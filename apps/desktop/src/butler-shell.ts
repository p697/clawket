import { Menu, Notification, Tray, nativeImage, type BrowserWindow, type MenuItemConstructorOptions } from 'electron';
import { join } from 'node:path';
import { butler, statusLine, type Butler, type Mood } from './butler';
import { Notices, outcome, type Notice } from './butler-notices';

// The cat in the menu bar or tray, and its system notifications. Lives in
// the trusted process and reads only the owner's own view. Every failure
// here is silent: without a tray or notifications the app works as before.
type Options = {
  /** Directory of the built main process, holding `tray/` and `icon.png`. */
  dir: string;
  window(): BrowserWindow | undefined;
  show(): void;
  /** Ask the owner's window to open one conversation, then show it. */
  open(scope: string): void;
  /** Read the owner's view once. Used only while the window is not in front. */
  refresh(): Promise<unknown>;
  notify(): boolean;
  hideRuns(): boolean;
  quit(): void;
};
type Icon = 'calm' | 'alert' | 'away';
const icons: Record<Mood, Icon> = {
  needs_you: 'alert',
  trouble: 'alert',
  working: 'calm',
  quiet: 'calm',
  away: 'away',
};
const nudge = 1500;

export function butlerShell(options: Options) {
  const mac = process.platform === 'darwin';
  const notices = new Notices();
  const shown = new Set<Notification>();
  let tray: Tray | undefined;
  let icon: Icon | undefined;
  let signature = '';
  let line: ReturnType<typeof statusLine> | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let reading = false;
  let closed = false;

  function image(name: Icon) {
    // macOS reads "Template" in the file name and adapts to the menu bar.
    const file = nativeImage.createFromPath(join(options.dir, 'tray', name + (mac ? 'Template.png' : '.png')));
    if (!file.isEmpty()) return file;
    const fallback = nativeImage.createFromPath(join(options.dir, 'icon.png'));
    return fallback.isEmpty() ? undefined : fallback.resize({ width: 18, height: 18 });
  }
  function menu(state?: Butler) {
    const rows: MenuItemConstructorOptions[] = [];
    if (state) {
      rows.push({ label: state.sentence, enabled: false });
      if (state.items.length) rows.push({ type: 'separator' });
      for (const item of state.items) rows.push({ label: item.label, click: () => options.open(item.scope) });
      rows.push({ type: 'separator' });
    }
    rows.push({ label: '打开 Clawket', click: options.show });
    rows.push({ label: '退出并断开本机连接', click: options.quit });
    return Menu.buildFromTemplate(rows);
  }
  function paint(state: Butler) {
    if (!tray || state.signature === signature) return;
    signature = state.signature;
    const next = icons[state.mood];
    if (next !== icon) {
      const file = image(next);
      if (file) tray.setImage(file);
      icon = next;
    }
    tray.setToolTip('Clawket · ' + state.sentence);
    if (mac) tray.setTitle(state.waiting > 0 ? String(state.waiting) : '');
    tray.setContextMenu(menu(state));
  }
  function looking() {
    const win = options.window();
    return !!win && !win.isDestroyed() && win.isVisible() && !win.isMinimized() && win.isFocused();
  }
  function announce(list: Notice[]) {
    if (!list.length || !Notification.isSupported()) return;
    for (const { title, body, scope } of list) {
      const item = new Notification({ title, body });
      // Keep a reference until it closes, or the click handler is collected.
      shown.add(item);
      if (shown.size > 12) shown.delete(shown.values().next().value!);
      item.on('click', () => {
        shown.delete(item);
        if (scope) options.open(scope);
        else options.show();
      });
      item.on('close', () => shown.delete(item));
      item.show();
    }
  }

  try {
    const first = image('calm');
    if (first) {
      tray = new Tray(first);
      icon = 'calm';
      tray.setToolTip('Clawket');
      tray.setContextMenu(menu());
      // Windows and Linux open the menu on right click only.
      if (!mac) tray.on('click', options.show);
    }
  } catch {
    tray = undefined;
  }

  return {
    // Called with every owner workspace read. Cheap, and repaints on change only.
    observe(agents: unknown) {
      if (closed) return;
      try {
        const state = butler(agents, { local: true, hideRuns: options.hideRuns() });
        const now = Date.now();
        announce(notices.observe(state.rows, state.connections, now, looking() || !options.notify()));
        line = statusLine(state, line, now);
        clearTimeout(expiry);
        if (line.until === undefined) paint(state);
        else expiry = setTimeout(() => {
          try {
            paint(state);
          } catch {
            /* The tray can disappear while waiting for the catalog. */
          }
        }, line.until - now);
      } catch {
        /* The tray and notifications are optional. */
      }
    },
    // Host events only hint how a run ended and, while nobody is looking,
    // ask for one coalesced read. The renderer's poll is throttled when hidden.
    event(id: string, event: unknown, catalog: boolean) {
      if (closed) return;
      const hint = outcome(id, event);
      if (hint) notices.settle(hint.address, hint.result, Date.now());
      if (!catalog || timer || looking()) return;
      timer = setTimeout(() => {
        timer = undefined;
        if (closed || reading || looking()) return;
        reading = true;
        void options
          .refresh()
          .catch(() => {})
          .finally(() => {
            reading = false;
          });
      }, nudge);
    },
    forget(id?: string) {
      notices.forget(id);
    },
    close() {
      closed = true;
      clearTimeout(timer);
      clearTimeout(expiry);
      for (const item of shown) item.close();
      shown.clear();
      try {
        tray?.destroy();
      } catch {
        /* Already gone. */
      }
      tray = undefined;
    },
  };
}
