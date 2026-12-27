import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { hostname } from 'node:os';
import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeTheme, powerMonitor, session, shell, systemPreferences } from 'electron';
import { closestLanguage, parseUp, type AskHost, type FromHost, type HostState, type ToHost, type Up } from '@clawket/inbox';
import type { Client } from '@clawket/engine/client';
import { EngineSession } from '../engine-session';
import { address, scheme } from './scheme';
import { interruptionRisk } from './updates';
import { Vault } from './vault';

declare const CLAWKET_LANGUAGES: string[];

export function bootState(vault: Vault): HostState {
  const language = closestLanguage(app.getLocale(), CLAWKET_LANGUAGES);
  return {
    kind: 'desktop', form: 'window', os: process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'windows' : 'linux',
    device: hostname(), version: app.getVersion(), language, rtl: ['ar', 'he', 'fa'].includes(language), online: true,
    look: {
      mode: nativeTheme.themeSource, scheme: nativeTheme.shouldUseDarkColors ? 'dark' : 'light', accent: 'mono', textScale: 1, chatFont: 1,
      bubble: { style: 'solid', opacity: 1 }, avatars: true, usage: false, reduceMotion: systemPreferences.getAnimationSettings().prefersReducedMotion,
      wallpaper: { kind: 'plain', blur: 0, dim: 0 },
    },
    can: {
      voice: false, camera: false, library: false, files: true, folder: true, paste: false, scan: false, share: false,
      save: true, preview: false, poster: false, favorites: false, haptics: false, badge: true, classic: false, notify: 'no', pages: [],
    },
    access: { full: true, canAdd: true, rules: [] }, insets: { top: 0, bottom: 0, left: 0, right: 0, keyboard: 0 },
    links: vault.links, sources: [{ id: 'here', kind: 'local' }], last: vault.last, prefs: vault.prefs,
  };
}

export async function createClientWindow(options: {
  dir: string;
  vault: Vault;
  attach(): Promise<Client>;
  show?: boolean;
  demo?: boolean;
  activity?(busy: boolean): void;
}) {
  const { dir, vault } = options;
  const isolated = session.fromPartition('clawket-client-' + randomUUID());
  isolated.setPermissionRequestHandler((_page, _permission, done) => done(false));
  isolated.setPermissionCheckHandler(() => false);
  if (options.demo) isolated.webRequest.onBeforeRequest((details, done) => {
    done({ cancel: /^(https?|wss?):/i.test(details.url) });
  });
  const win = new BrowserWindow({
    width: 1190, height: 790, minWidth: 350, minHeight: 460, title: 'Clawket', show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#161617' : '#ffffff',
    webPreferences: {
      preload: join(dir, 'preload.cjs'), session: isolated, sandbox: true, contextIsolation: true,
      nodeIntegration: false, nodeIntegrationInWorker: false, webviewTag: false, webSecurity: true,
    },
  });
  let deferred: string[] = [];
  const state = () => {
    const settings = bootState(vault);
    const boot = vault.boot();
    settings.last = boot.last;
    deferred = boot.deferred;
    if (options.demo) {
      Object.assign(settings, { language: 'zh-Hans', rtl: false, device: 'Demo', prefs: { ...settings.prefs, demo: 'isolated' } });
      Object.assign(settings.can, { files: false, folder: false, save: false, badge: false });
    }
    return settings;
  };
  let run = randomUUID();
  const page = win.webContents;
  const send = (message: FromHost) => {
    if (!page.isDestroyed() && page.getURL() === address) page.send('client:down', JSON.stringify({ v: 1, run, ...message }));
  };
  const busy = new Set<string>();
  const engine = new EngineSession({
    source: 'here', attach: options.attach,
    send(message) {
      const { event } = message;
      if (event.t === 'items' || event.t === 'hello') {
        busy.clear();
        for (const item of event.items) if (interruptionRisk(item)) busy.add(item.key);
      }
      if (event.t === 'item') {
        if (interruptionRisk(event.item)) busy.add(event.item.key);
        else busy.delete(event.item.key);
      }
      if (event.t === 'done' || event.t === 'gone') busy.delete(event.key);
      options.activity?.(busy.size > 0);
      send(message);
    },
  });
  const presence = setInterval(() => {
    if (!options.demo) engine.presence(powerMonitor.getSystemIdleTime(), powerMonitor.getSystemIdleState(120) === 'locked');
  }, 20_000);
  const root = join(dir, 'page');
  const policy = JSON.parse(readFileSync(join(root, 'headers.json'), 'utf8'))['Content-Security-Policy'];
  isolated.protocol.handle('clawket-app', scheme(root, policy, request => engine.media(request)));
  page.setWindowOpenHandler(() => ({ action: 'deny' }));
  page.on('will-navigate', event => event.preventDefault());
  page.on('will-redirect', event => event.preventDefault());
  page.on('will-attach-webview', event => event.preventDefault());
  const pending = new Set<string>();
  const sends = (m: ToHost) => {
    if (options.demo && ['open', 'badge', 'link/save'].includes(m.t)) return;
    switch (m.t) {
      case 'hello': send({ t: 'boot', run, ...state() }); return;
      case 'painted':
        for (const key of deferred.splice(0)) {
          const draft = vault.last?.drafts[key];
          if (draft) send({ t: 'draft', key, draft });
        }
        return;
      case 'drop': pending.delete(m.ask); return;
      case 'start': case 'front': case 'view': engine.hear(m); return;
      case 'theme': nativeTheme.themeSource = m.mode; return;
      case 'badge': app.setBadgeCount(Math.max(0, Math.min(9999, Math.floor(m.n)))); return;
      case 'open': {
        const url = new URL(m.url);
        if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) void shell.openExternal(url.href).catch(() => {});
        return;
      }
      case 'link/save': vault.save(m.link); send({ t: 'links', links: vault.links }); return;
      case 'link/drop': {
        const link = vault.links.find(row => row.id === m.id);
        if (!link) return;
        const zh = app.getLocale().startsWith('zh');
        if (dialog.showMessageBoxSync(win, {
          message: zh ? '移除这台电脑和它在本机的草稿与记录？' : 'Remove this computer and its local drafts and history?',
          detail: link.name, buttons: zh ? ['取消', '移除'] : ['Cancel', 'Remove'], defaultId: 0, cancelId: 0,
        }) !== 1) return;
        try {
          vault.drop(link.id);
          send({ t: 'links', links: vault.links });
        } catch {
          dialog.showErrorBox('Clawket', zh ? '无法保存更改，电脑仍在列表中。' : 'Could not save changes. The computer is still linked.');
        }
        return;
      }
      default: vault.keep(m);
    }
  };
  const asks = async (m: AskHost) => {
    if (options.demo && (['link/new', 'link/dh', 'file', 'pick', 'folder'].includes(m.t) ||
      (m.t === 'source' && ['invite', 'away', 'lan', 'show', 'manage'].includes(m.name)))) {
      return { ok: false, code: 'unsupported' } as const;
    }
    switch (m.t) {
      case 'bytes': case 'source':
        if (m.t === 'source' && m.name === 'retire') return { ok: false, code: 'denied' } as const;
        return engine.answer(m);
      case 'link/new': return { ok: true, r: vault.create(m.pub) } as const;
      case 'link/dh': return { ok: true, r: vault.dh(m.link, m.pub) } as const;
      case 'kept': return { ok: true, r: vault.last?.conv?.key === m.key ? vault.last.conv : null } as const;
      case 'copy': clipboard.writeText(m.text); return { ok: true, r: true } as const;
      case 'folder': {
        const result = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
        return result.canceled ? { ok: false, code: 'cancelled' } as const : { ok: true, r: { path: result.filePaths[0] } } as const;
      }
      case 'pick': {
        if (m.from !== 'files') break;
        const result = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'] });
        if (result.canceled) return { ok: false, code: 'cancelled' } as const;
        return { ok: true, r: await vault.pick(result.filePaths.slice(0, Math.min(12, Math.max(0, m.max)))) } as const;
      }
      case 'pic': return { ok: true, r: vault.pic(m.id, m.at, m.n) } as const;
      case 'file': {
        if (m.then !== 'save') break;
        const file = vault.collect(m);
        if (file) {
          const { filePath } = await dialog.showSaveDialog(win, { defaultPath: file.name });
          if (!filePath) return { ok: false, code: 'cancelled' } as const;
          await file.save(filePath);
        }
        return { ok: true, r: true } as const;
      }
    }
    return { ok: false, code: 'unsupported' } as const;
  };
  function hear(event: Electron.IpcMainEvent, raw: unknown) {
    if (event.sender !== page || event.senderFrame !== page.mainFrame || page.getURL() !== address || typeof raw !== 'string') return;
    const m = parseUp(raw, run);
    if (!m) return;
    if ('unsupported' in m) return send({ t: 'answer', ask: m.unsupported, ok: false, code: 'unsupported' });
    if (!m.ask || m.t === 'drop') {
      try { sends(m as ToHost); } catch { /* A malformed address cannot navigate this window. */ }
      return;
    }
    if (pending.has(m.ask) || pending.size >= 128) return;
    const ask = m.ask, from = run;
    pending.add(ask);
    void asks(m as Up & AskHost).catch(() => ({ ok: false, code: 'failed' } as const)).then(answer => {
      if (run === from && pending.delete(ask)) send({ t: 'answer', ask, ...answer });
    });
  }
  const theme = () => send({ t: 'look', look: bootState(vault).look });
  nativeTheme.on('updated', theme);
  ipcMain.on('client:up', hear);
  page.on('did-start-navigation', details => {
    if (details.isMainFrame && !details.isSameDocument) {
      run = randomUUID();
      pending.clear();
      deferred = [];
      engine.resetPage();
    }
  });
  win.on('focus', () => send({ t: 'active', on: true }));
  win.on('blur', () => send({ t: 'active', on: false }));
  win.once('closed', () => {
    ipcMain.removeListener('client:up', hear);
    nativeTheme.removeListener('updated', theme);
    pending.clear();
    clearInterval(presence);
    engine.close();
    vault.flush();
    isolated.protocol.unhandle('clawket-app');
  });
  await win.loadURL(address);
  if (options.show !== false) win.show();
  return win;
}
