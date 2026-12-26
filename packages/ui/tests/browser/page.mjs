// What the checks share: one window at a time, emulated like the device it stands for, cut off from the network.
import { app, BrowserWindow, nativeImage, session } from 'electron';
import { readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { inspect } from './inspect.mjs';

const { CLAWKET_PAGES: PAGES, CLAWKET_SHOTS: SHOTS } = process.env;
/** Of the keys a check presses. */
const CODES = { Enter: 13, Escape: 27, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, k: 75 };
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' };

/** Serves the web build as the Worker will: files of the folder, with the headers the build wrote. */
async function serve(folder) {
  const headers = JSON.parse(readFileSync(path.join(folder, 'headers.json'), 'utf8'));
  const server = http.createServer((request, response) => {
    const file = path.join(folder, path.normalize(new URL(request.url, 'http://page').pathname).replace(/\/$/, '/index.html'));
    try {
      const body = readFileSync(file);
      response.writeHead(200, { ...headers, 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream' }).end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return { address: `http://127.0.0.1:${server.address().port}/`, close: () => server.close() };
}

/** Everything the page asked for outside its own folder or server, and everything it complained about. */
const foreign = [];
const complaints = [];

/** `fingers`: `finger` will be used. */
export async function openPage({ width, height = 860, touch = false, fingers = false }) {
  const window = new BrowserWindow({
    // Linux draws a hidden window about once a second. On its virtual screen nobody minds a window that shows.
    show: fingers && Boolean(process.env.CI) && process.platform === 'linux',
    width, height, useContentSize: true,
    // Drawn off screen: a window that is only hidden stands still for two seconds after every picture taken of it.
    // But Electron crashes when a finger comes to the second page that is drawn off screen.
    webPreferences: { offscreen: !fingers, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  const { webContents } = window;
  // Emulation needs a page to act on, and never answers without one.
  await webContents.loadURL('about:blank');
  webContents.debugger.attach('1.3');
  const send = (method, params) => webContents.debugger.sendCommand(method, params);
  const resize = (size) => send('Emulation.setDeviceMetricsOverride', { width: size, height, deviceScaleFactor: 1, mobile: touch });
  await resize(width);
  // The window is never in front, and the page still has to show where the focus is.
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await send('Emulation.setTouchEmulationEnabled', { enabled: touch, maxTouchPoints: touch ? 5 : 1 });
  webContents.on('console-message', ({ level, message }) => {
    if (level === 'error') complaints.push(message);
  });
  const run = (work, ...values) => webContents.executeJavaScript(`(${work})(...${JSON.stringify(values)})`);
  /** The last change is drawn: every picture is there, and whatever moves once has arrived. */
  const settle = () => run(async () => {
    const frame = () => new Promise((done) => requestAnimationFrame(done));
    const moves = ({ effect, playState }) => playState === 'running' && effect.getComputedTiming().endTime < Infinity;
    await frame();
    do await frame();
    while (document.getAnimations().some(moves) || [...document.images].some(({ complete }) => !complete));
    await frame();
  });
  let server;
  return {
    run,
    settle,
    /** Another width for the same page, as when a window is dragged. */
    resize: async (size, nextHeight = height) => {
      height = nextHeight;
      await resize(size);
      await settle();
    },
    async load(name, options = {}) {
      const folder = path.join(PAGES, name);
      server?.close();
      server = name.startsWith('web') ? await serve(folder) : undefined;
      const address = new URL(server?.address ?? pathToFileURL(path.join(folder, 'index.html')));
      address.hash = encodeURIComponent(JSON.stringify(options));
      // The same document with another hash would not load again.
      await webContents.loadURL('about:blank');
      await webContents.loadURL(address.href);
      // Pictures come a frame after the words.
      await waitFor(() => run(() => document.querySelector('.home') !== null
        && (!document.querySelector('.row') || document.querySelector('.row img') !== null)), `${name} to draw`);
      await settle();
    },
    /** Runs `work` in every page loaded from now on, before anything of its own. */
    before: (work) => send('Page.enable').then(() => send('Page.addScriptToEvaluateOnNewDocument', { source: `(${work})()` })),
    /** What a computer sends, as an event of the scripted source. */
    tell: async (event) => {
      await run((sent) => window.scripted.source.tell(sent), event);
      await settle();
    },
    /** Taps an element and waits until its effect is drawn. */
    tap: async (selector) => {
      await run((name) => document.querySelector(name).click(), selector);
      await settle();
    },
    /**
     * A finger goes from one point to the next and lifts, as `[x, y]`. `hold`: how long it rests at the end.
     * `steps`: moves between two points.
     */
    finger: async (points, { hold = 0, steps = 6 } = {}) => {
      const touch = (type, at) => send('Input.dispatchTouchEvent', { type, touchPoints: at ? [{ x: at[0], y: at[1] }] : [] });
      await touch('touchStart', points[0]);
      for (let index = 1; index < points.length; index += 1) {
        const [from, to] = [points[index - 1], points[index]];
        for (let step = 1; step <= steps; step += 1) await touch('touchMove', [0, 1].map((axis) => from[axis] + ((to[axis] - from[axis]) * step) / steps));
      }
      if (hold) await new Promise((done) => setTimeout(done, hold));
      await touch('touchEnd');
      await settle();
    },
    /** Presses one key after the other, as `Escape` or `Meta+k`. */
    keys: async (...names) => {
      for (const name of names) {
        const [key, ...held] = name.split('+').reverse();
        const event = { key, code: key.length === 1 ? `Key${key.toUpperCase()}` : key, windowsVirtualKeyCode: CODES[key], modifiers: held.includes('Meta') ? 4 : 0 };
        await send('Input.dispatchKeyEvent', { type: key === 'Enter' ? 'keyDown' : 'rawKeyDown', ...event, ...(key === 'Enter' && { text: '\r' }) });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', ...event });
        await settle();
      }
    },
    write: async (text) => {
      await send('Input.insertText', { text });
      await settle();
    },
    /** A click with the other button of a mouse. */
    menu: async ([x, y]) => {
      for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button: 'right', clickCount: 1 });
      await settle();
    },
    set: async (change) => {
      await run((wanted) => window.scripted.host.set(wanted), change);
      await settle();
    },
    /** The problems of what is on screen, and how many texts were looked at. */
    inspect: () => run(inspect),
    /**
     * Takes a picture, proves that something was drawn, and keeps it when pictures were asked for. A picture takes
     * longer than looking at the texts, so a screen like others gets one (`asked`) only for a person who wants it.
     */
    async shoot(name, asked = false) {
      if (asked && (!SHOTS || process.env.CI)) return;
      const { data } = await send('Page.captureScreenshot', { format: 'png' });
      const picture = Buffer.from(data, 'base64');
      const pixels = nativeImage.createFromBuffer(picture).toBitmap();
      const colors = new Set();
      for (let at = 0; at < pixels.length && colors.size < 8; at += 4) colors.add(pixels.readUInt32LE(at));
      if (colors.size < 8) throw new Error(`${name}: the picture has only ${colors.size} colors`);
      if (SHOTS) writeFileSync(path.join(SHOTS, `${name}.png`), picture);
    },
    close() {
      server?.close();
      window.destroy();
    },
  };
}

export async function waitFor(ready, what, longest = 10_000) {
  const until = Date.now() + longest;
  while (!(await ready())) {
    if (Date.now() > until) throw new Error(`Waited too long for ${what}`);
    await new Promise((done) => setTimeout(done, 30));
  }
}

/** Changes the language of the scripted shell and waits until the page speaks it. */
export async function speak(page, language) {
  await page.set({ language });
  await waitFor(() => page.run((wanted) => document.documentElement.lang === wanted, language), language);
  await page.settle();
}

/** What was asked for or complained about since the last call. */
export const taken = () => ({ foreign: foreign.splice(0), complaints: complaints.splice(0) });

/** Runs a check and ends the process with its result. Electron is ready only after this module has loaded. */
export function runCheck(name, work) {
  const started = Date.now();
  app.whenReady().then(async () => {
    app.on('window-all-closed', () => undefined);
    session.defaultSession.webRequest.onBeforeRequest((request, answer) => {
      const { protocol, hostname } = new URL(request.url);
      const own = ['file:', 'data:', 'blob:', 'about:'].includes(protocol) || hostname === '127.0.0.1';
      if (!own) foreign.push(request.url);
      answer({ cancel: !own });
    });
    const report = await work();
    console.log(`${name}: ${report} (${Math.round((Date.now() - started) / 1000)} s)`);
    app.exit(0);
  }).catch((error) => {
    console.error(`${name}: ${error.stack}`);
    if (complaints.length) console.error(`The page said: ${[...new Set(complaints)].join('\n').slice(0, 2000)}`);
    app.exit(1);
  });
}
