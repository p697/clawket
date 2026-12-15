import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Agent, Thread } from '../src/model';

// A stand-in for Electron: the shell must work, or fail silently, around it.
const electron = vi.hoisted(() => {
  type Row = { label?: string; type?: string; enabled?: boolean; click?: () => void };
  const state = {
    trays: [] as FakeTray[],
    notices: [] as FakeNotification[],
    supported: true,
    brokenTray: false,
    images: [] as string[],
  };
  class FakeTray {
    calls: [string, unknown][] = [];
    menu: Row[] = [];
    handlers = new Map<string, () => void>();
    constructor(public image: { path: string }) {
      if (state.brokenTray) throw Error('no tray');
      state.trays.push(this);
    }
    setImage(image: { path: string }) {
      this.image = image;
      this.calls.push(['image', image.path]);
    }
    setToolTip(text: string) {
      this.calls.push(['tip', text]);
    }
    setTitle(text: string) {
      this.calls.push(['title', text]);
    }
    setContextMenu(menu: Row[]) {
      this.menu = menu;
      this.calls.push(['menu', menu.map((row) => row.label ?? row.type)]);
    }
    on(event: string, handler: () => void) {
      this.handlers.set(event, handler);
    }
    destroy() {
      this.calls.push(['destroy', undefined]);
    }
  }
  class FakeNotification {
    static isSupported = () => state.supported;
    handlers = new Map<string, () => void>();
    shown = false;
    constructor(public options: { title: string; body: string }) {
      state.notices.push(this);
    }
    on(event: string, handler: () => void) {
      this.handlers.set(event, handler);
    }
    show() {
      this.shown = true;
    }
    close() {}
  }
  return {
    state,
    Tray: FakeTray,
    Notification: FakeNotification,
    Menu: { buildFromTemplate: (rows: Row[]) => rows },
    nativeImage: {
      createFromPath(path: string) {
        state.images.push(path);
        return { path, isEmpty: () => false, resize: () => ({ path }) };
      },
    },
  };
});
vi.mock('electron', () => electron);

import { butlerShell } from '../src/butler-shell';

const thread = (key: string, extra: Partial<Thread> = {}): Thread => ({
  id: 'codex',
  key,
  title: 'Chat ' + key,
  preview: '',
  updated: 1,
  active: false,
  mode: 'send',
  ...extra,
});
const agents = (sessions: Thread[], extra: Partial<Agent> = {}): Agent[] => [
  {
    id: 'codex',
    backend: 'codex',
    label: 'codex',
    installed: true,
    connected: true,
    sessions,
    projects: [],
    create: true,
    images: false,
    ...extra,
  },
];

function fixture(focused = false) {
  const win = { focused, visible: true };
  const calls = { open: [] as string[], show: 0, refresh: 0, quit: 0 };
  let notify = true;
  const shell = butlerShell({
    dir: '/app',
    window: () =>
      ({
        isDestroyed: () => false,
        isVisible: () => win.visible,
        isMinimized: () => false,
        isFocused: () => win.focused,
      }) as never,
    show: () => void calls.show++,
    open: (scope) => void calls.open.push(scope),
    refresh: async () => void calls.refresh++,
    notify: () => notify,
    hideRuns: () => true,
    quit: () => void calls.quit++,
  });
  return { shell, win, calls, tray: () => electron.state.trays.at(-1)!, mute: () => (notify = false) };
}

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 });
  Object.assign(electron.state, { trays: [], notices: [], images: [], supported: true, brokenTray: false });
});
afterEach(() => vi.useRealTimers());

describe('butler tray', () => {
  it('shows the sentence and the waiting conversations, and repaints only on change', () => {
    const { shell, calls, tray } = fixture();
    expect(tray().menu.map((row) => row.label)).toEqual(['打开 Clawket', '退出并断开本机连接']);
    const waiting = agents([thread('a', { attention: 'approval', active: true }), thread('b', { active: true })]);
    shell.observe(waiting);
    expect(tray().image.path).toContain('alert');
    expect(tray().menu).toMatchObject([
      { label: '1 个在等你 · 1 个在干活', enabled: false },
      { type: 'separator' },
      { label: 'Codex · Chat a · 等你确认' },
      { type: 'separator' },
      { label: '打开 Clawket' },
      { label: '退出并断开本机连接' },
    ]);
    tray().menu[2].click!();
    expect(calls.open).toEqual([JSON.stringify(['codex', 'a'])]);
    tray().menu.at(-1)!.click!();
    expect(calls.quit).toBe(1);

    const painted = tray().calls.length;
    // Token traffic and previews do not change what the cat says.
    shell.observe(
      agents([thread('a', { attention: 'approval', active: true }), thread('b', { active: true, preview: 'x' })]),
    );
    shell.observe(waiting);
    expect(tray().calls.length).toBe(painted);

    shell.observe(agents([thread('a'), thread('b')]));
    expect(tray().image.path).toContain('calm');
    expect(tray().menu[0]).toMatchObject({ label: '都歇着呢', enabled: false });
    shell.observe(agents([], { connected: false }));
    expect(tray().image.path).toContain('away');
    shell.close();
    expect(tray().calls.at(-1)).toEqual(['destroy', undefined]);
    // Late reads after quit are ignored.
    shell.observe(waiting);
    expect(tray().calls.at(-1)).toEqual(['destroy', undefined]);
  });

  it('uses the tile icon, a click to open and no title outside macOS', () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try {
      const { shell, calls, tray } = fixture();
      expect(electron.state.images.at(-1)).toMatch(/[\\/]tray[\\/]calm\.png$/);
      tray().handlers.get('click')!();
      expect(calls.show).toBe(1);
      shell.observe(agents([thread('a', { attention: 'input' })]));
      expect(tray().image.path).toMatch(/[\\/]tray[\\/]alert\.png$/);
      expect(tray().calls.some(([name]) => name === 'title')).toBe(false);
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
    const mac = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    try {
      const { shell, tray } = fixture();
      expect(electron.state.images.at(-1)).toMatch(/calmTemplate\.png$/);
      expect(tray().handlers.has('click')).toBe(false);
      shell.observe(agents([thread('a', { attention: 'input' }), thread('b', { attention: 'approval' })]));
      expect(tray().calls).toContainEqual(['title', '2']);
      shell.observe(agents([thread('a'), thread('b')]));
      expect(tray().calls).toContainEqual(['title', '']);
    } finally {
      Object.defineProperty(process, 'platform', mac);
    }
  });

  it('does not report an absent roster while a catalog is merely slow', () => {
    const { shell, tray } = fixture();
    shell.observe(agents([thread('a', { active: true })]));
    const slow = agents([], { connected: false, issue: 'timeout' });
    shell.observe(slow);
    expect(tray().menu[0].label).toBe('1 个在干活');
    vi.advanceTimersByTime(16_000);
    expect(tray().menu[0].label).toBe('Agent 暂时没回应');
    shell.observe(slow);
    expect(tray().menu[0].label).toBe('Agent 暂时没回应');
  });

  it('updates the menu during an unrelated reconnect and retires the last request immediately', () => {
    const { shell, tray, calls } = fixture();
    const missing = agents([], { id: 'pi', backend: 'pi', label: 'Pi', connected: false, reconnecting: true })[0];
    const ask = thread('a', { attention: 'input' });
    const approve = thread('b', { attention: 'approval' });
    const failed = thread('c', { attention: 'error' });
    shell.observe(agents([thread('a', { active: true })]));
    shell.observe([missing]);
    shell.observe([missing, ...agents([ask, approve, failed])]);
    expect(tray().menu[0].label).toBe('2 个在等你 · 1 个出了问题');
    shell.observe([missing, ...agents([ask, failed])]);
    expect(tray().menu[0].label).toBe('1 个在等你 · 1 个出了问题');
    tray().menu[2].click!();
    expect(calls.open).toEqual([JSON.stringify(['codex', 'a'])]);
    shell.observe([missing, ...agents([failed])]);
    expect(tray().menu[0].label).toBe('1 个出了问题');
    expect(tray().menu[2].label).toBe('Codex · Chat c · 出了问题');
    tray().menu[2].click!();
    expect(calls.open.at(-1)).toBe(JSON.stringify(['codex', 'c']));
    shell.observe([missing, ...agents([thread('c')])]);
    vi.advanceTimersByTime(16_000);
    expect(tray().menu.map((item) => item.label)).toEqual(['都歇着呢', undefined, '打开 Clawket', '退出并断开本机连接']);
  });

  it('keeps working without a tray, and survives malformed input', () => {
    electron.state.brokenTray = true;
    const { shell } = fixture();
    expect(electron.state.trays).toHaveLength(0);
    expect(() => {
      shell.observe(agents([thread('a', { active: true })]));
      shell.observe(agents([thread('a')]));
      shell.observe(undefined);
      shell.observe([null, { id: 3 }]);
      shell.event('codex', null, true);
      shell.forget();
      shell.close();
    }).not.toThrow();
    // Notifications do not depend on the tray.
    expect(electron.state.notices.map((n) => n.options.body)).toEqual(['干完了']);
  });
});

describe('butler notifications', () => {
  it('notifies on a transition while the window is not in front, and opens the conversation on click', () => {
    const { shell, calls } = fixture();
    shell.observe(agents([thread('a', { attention: 'approval', active: true })]));
    expect(electron.state.notices).toHaveLength(0);
    shell.observe(agents([thread('a', { active: true }), thread('b', { attention: 'input', active: true })]));
    expect(electron.state.notices.map((n) => [n.options, n.shown])).toEqual([
      [{ title: 'Codex', body: '在等你回答' }, true],
    ]);
    electron.state.notices[0].handlers.get('click')!();
    expect(calls.open).toEqual([JSON.stringify(['codex', 'b'])]);
  });

  it('stays quiet in front of the person, when turned off, or when the system has none', () => {
    const front = fixture(true);
    front.shell.observe(agents([thread('a', { active: true })]));
    front.shell.observe(agents([thread('a')]));
    const off = fixture();
    off.mute();
    off.shell.observe(agents([thread('a', { active: true })]));
    off.shell.observe(agents([thread('a')]));
    electron.state.supported = false;
    const none = fixture();
    none.shell.observe(agents([thread('a', { active: true })]));
    expect(() => none.shell.observe(agents([thread('a')]))).not.toThrow();
    expect(electron.state.notices).toHaveLength(0);
  });

  it('names a failed run, and reads once for the hidden window after catalog events', async () => {
    const { shell, calls, win } = fixture();
    shell.observe(agents([thread('a', { active: true })]));
    const failed = { payload: { type: 'run_finished', sessionKey: 'a', runId: 'r', stopReason: 'error' } };
    shell.event('codex', failed, true);
    shell.event('codex', failed, true);
    shell.event('codex', { payload: { type: 'agent_message_chunk', sessionKey: 'a' } }, false);
    expect(calls.refresh).toBe(0);
    await vi.advanceTimersByTimeAsync(1500);
    expect(calls.refresh).toBe(1);
    shell.observe(agents([thread('a')]));
    expect(electron.state.notices.map((n) => n.options.body)).toEqual(['出了问题']);
    // In front, the window's own poll feeds the butler.
    win.focused = true;
    shell.event('codex', failed, true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls.refresh).toBe(1);
    // A lost socket makes the next catalog a baseline.
    win.focused = false;
    shell.observe(agents([thread('a', { active: true })]));
    shell.forget('codex');
    shell.observe(agents([thread('a')]));
    expect(electron.state.notices).toHaveLength(1);
  });
});
