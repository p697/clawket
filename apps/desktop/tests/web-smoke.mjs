// Explicit integration test. Run via npm run web:smoke. No user inventory,
// system browser, local credentials or services are loaded by the fixture.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { WebSocket } from 'ws';

const base = fileURLToPath(new URL('../', import.meta.url));
export async function localWorker() {
  const { unstable_dev } = await import('wrangler');
  const worker = await unstable_dev(join(base, 'web/worker.ts'), {
    config: join(base, 'web/wrangler.jsonc'),
    port: 0,
    ip: '127.0.0.1',
    inspectorPort: 0,
    logLevel: 'error',
    inspect: false,
    persist: false,
    local: true,
    envFiles: [],
    experimental: {
      watch: false,
      disableDevRegistry: true,
      disableExperimentalWarning: true,
      forceLocal: true,
    },
  });
  return { origin: 'http://127.0.0.1:' + worker.port, stop: () => worker.stop() };
}

export async function fixtureModule(dir) {
  const file = join(dir, 'web-fixture.cjs');
  await build({
    stdin: {
      contents: [
        "export {Chat} from './src/chat';",
        "export {serve} from './src/server';",
        "export {identity} from './src/model';",
        "export * from '../mobile/src/web-access/channel';",
        "export * from '../mobile/src/web-access/guest';",
        "export * from '../mobile/src/web-access/phone';",
        "export * from '../mobile/src/web-access/desktop-ticket';",
        "export {pairDesktop} from '../mobile/src/connection/pairing/desktop-pairing';",
      ].join('\n'),
      resolveDir: base,
    },
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'cjs',
    outfile: file,
    logLevel: 'error',
    plugins: [
      {
        name: 'sample-machine',
        setup(builder) {
          builder.onResolve({ filter: /^node:os$/ }, () => ({ path: 'os', namespace: 'sample' }));
          builder.onLoad({ filter: /.*/, namespace: 'sample' }, () => ({
            contents: 'export const hostname=()=>"Studio";export const networkInterfaces=()=>({})',
          }));
        },
      },
    ],
  });
  return createRequire(import.meta.url)(file);
}

function socketURL(origin) {
  const target = new URL(origin);
  assert.equal(origin, target.origin);
  assert.ok(target.protocol === 'https:' || (target.hostname === '127.0.0.1' && target.protocol === 'http:'));
  return (target.protocol === 'https:' ? 'wss://' : 'ws://') + target.host;
}

async function until(predicate, label, timeout = 8000) {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeout) throw Error('Timed out waiting for ' + label);
    await pause(25);
  }
}

export async function exercise(origin) {
  const dir = await mkdtemp(join(tmpdir(), 'ck-web-'));
  let chat;
  const guests = [];
  try {
    const url = socketURL(origin);
    const {
      Chat,
      identity,
      newKey,
      joinRoom,
      ticket,
      parseTicket,
      ask,
      checkDigits,
      reviewComputer,
      reviewVisits,
      parseComputer,
      desktopKey, desktopChoices, pairDesktop,
      webOrigin,
    } = await fixtureModule(dir);
    assert.notEqual(origin, webOrigin, 'Use web:renderer -- --production with a browser on the public site');
    const request = (path, init) =>
      fetch(origin + path, { ...init, redirect: 'error', signal: AbortSignal.timeout(15000) });
    const health = await request('/health');
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { service: 'clawket-browser', protocol: 1 });
    const page = await request('/');
    assert.equal(page.status, 200);
    assert.match(page.headers.get('Content-Type') ?? '', /text\/html/);
    assert.match(page.headers.get('Cache-Control') ?? '', /no-store/);
    assert.match(page.headers.get('Content-Security-Policy') ?? '', /frame-ancestors 'none'/);
    assert.ok((await page.text()).includes('/ui.js'));
    for (const path of ['/ui.js', '/ui.css', '/breeze.jpg', '/breeze-dusk.jpg', '/cat.svg', '/codex.png']) {
      const asset = await request(path, { method: 'HEAD' });
      assert.equal(asset.status, 200, path);
    }
    assert.equal((await request('/api', { method: 'POST' })).status, 405);
    assert.equal((await request('/main.mjs')).status, 404);
    assert.equal((await request('/wire/1/visit/guest/' + 'a'.repeat(64))).status, 403);
    console.log('PASS public shell, artwork, headers and private boundary');

    let sends = 0;
    const messages = [{ role: 'assistant', text: 'Welcome to the test workspace', id: 'start' }];
    const device = { id: 'codex', label: 'Codex', backend: 'codex', installed: true, connected: true };
    const host = {
      inventory: async () => [device],
      start: async () => device,
      invite: async () => ({ qr: 'test' }),
      close: async () => {},
      async call(_id, method, params) {
        if (method === 'sessions.list')
          return ['one', 'two', 'unshared'].map((key) => ({
            key,
            title: key,
            source: 'bridge',
            canContinue: true,
          }));
        if (method === 'chat.history') return { key: params.sessionKey, messages };
        if (method === 'chat.send') {
          sends++;
          messages.push({ id: 'reply', role: 'assistant', text: 'Confirmed by the sample agent' });
          return { runId: 'accepted' };
        }
        return [];
      },
    };
    // A local or isolated preview deployment uses one origin for both roles.
    const socket = (path) => new globalThis.WebSocket(url + path);
    chat = new Chat(host, { socket, pickDirectory: async () => undefined, openBrowser: () => {} });
    const owner = (op, additional = {}) => chat.handle(chat.access.owner, { ...additional, op }, 'local');
    const one = { id: 'codex', key: 'one' },
      two = { ...one, key: 'two' };
    const payload = { ...one, scope: identity(one), additional: [identity(two)], connections: 0 };
    function connect(key, lane) {
      const entry = { waiting: false, ready: false, closed: false };
      entry.guest = joinRoom(
        key,
        lane,
        {
          waiting: () => {
            entry.waiting = true;
          },
          opened: () => {
            entry.ready = true;
          },
          closed: () => {
            entry.closed = true;
          },
        },
        lane === 'visit' ? (path) => new WebSocket(url + path, { origin }) : socket,
      );
      guests.push(entry.guest);
      return entry;
    }
    // Use the real worker and phone decoder. The host and final claim are
    // fixtures, so this never consumes an actual Registry invitation.
    const other = { ...device, id: 'pi:demo', backend: 'pi', label: 'Pi', project: 'Example' };
    const sample = new Chat({
      ...host,
      inventory: async () => [device, other],
      invite: async id => {
        const b = id === device.id ? device.backend : other.backend;
        return { qr: JSON.stringify({ v: 2, k: 'cp', b, s: 'https://' + b + '-registry.clawket.ai',
          g: 'fixture', a: 'sample' }) };
      },
    }, { socket, pickDirectory: async () => undefined, openBrowser: () => {} });
    try {
      const group = await sample.handle(sample.access.owner,
        { op: 'desktopPair', ids: [device.id, other.id], connections: 0 }, 'local');
      const pairKey = desktopKey(group.manual);
      assert.equal(checkDigits(pairKey), group.code);
      const pairing = connect(pairKey, 'enroll');
      await until(() => pairing.ready, 'desktop pairing');
      const offered = await desktopChoices(pairing.guest, pairKey);
      const results = [];
      await pairDesktop({ room: pairing.guest, choices: offered, selected: [0, 1],
        pro: () => true, current: () => true, allowed: () => true, progress() {},
        async connect(payload, kind) { results.push(kind); return 'saved'; },
      });
      assert.deepEqual(results, ['codex', 'pi']);
      assert.equal((await pairing.guest.call('desktop.invite', { index: 0 })).status, 403);
      pairing.guest.close();
      console.log('PASS one desktop code, two mobile invitations, no replay');
    } finally { sample.disconnected(); }
    const key = newKey();
    const browser = connect(key, 'visit');
    await until(() => browser.waiting, 'browser');
    const direct = await owner('webAllow', { ...payload, ticket: ticket('visit', key) });
    await until(() => browser.ready, 'desktop grant');
    const read = await ask(browser.guest, 'workspace');
    assert.equal(read.local, false);
    assert.equal(read.write, false);
    assert.deepEqual(read.agents[0].sessions.map((t) => t.key).sort(), ['one', 'two']);
    assert.equal((await browser.guest.call('approve', one)).status, 403);
    assert.equal((await browser.guest.call('history', { ...one, key: 'unshared' })).status, 403);
    assert.equal(
      (await browser.guest.call('send', { ...one, text: 'private', nonce: randomUUID() })).status,
      403,
    );
    assert.equal(sends, 0);
    assert.equal((await ask(browser.guest, 'history', two)).messages.length, 1);
    await owner('revoke', { grant: direct.id });
    await until(() => browser.closed, 'desktop revoke');
    await assert.rejects(browser.guest.call('status'));
    console.log('PASS read-only, exact selection, no approvals or sending, desktop revocation');

    const qr = await owner('enrollPhone', { ...payload, write: true });
    const enrollment = parseTicket(qr.manual);
    assert.equal(enrollment.lane, 'enroll');
    assert.equal(checkDigits(enrollment.key), qr.code);
    const link = connect(enrollment.key, 'enroll');
    await until(() => link.ready, 'enrollment');
    const associated = await reviewComputer(link.guest);
    assert.equal(associated.choices.length, 2);
    const deviceKey = parseComputer({ ...(await ask(link.guest, 'accept')), code: qr.code }, Date.now());
    assert.ok(deviceKey);
    link.guest.close();
    await until(() => chat.web.list().some((d) => d.online), 'desktop phone listener');
    const phone = connect(deviceKey.key, 'phone');
    await until(() => phone.ready, 'phone');
    const next = newKey();
    const writable = connect(next, 'visit');
    await until(() => writable.waiting, 'second browser');
    const allow = { ticket: ticket('visit', next), picks: [1], write: true };
    assert.equal((await phone.guest.call('allow', { ...allow, picks: [2] })).status, 403);
    await ask(phone.guest, 'allow', allow);
    await until(() => writable.ready, 'phone grant');
    const state = await ask(writable.guest, 'workspace');
    assert.equal(state.write, true);
    assert.equal(state.agents[0].sessions.length, 1);
    assert.equal(state.agents[0].sessions[0].key, two.key);
    const message = { ...two, text: '校验一次发送', nonce: randomUUID() };
    assert.equal((await ask(writable.guest, 'send', message)).status, 'accepted');
    assert.equal(sends, 1);
    assert.equal((await ask(writable.guest, 'history', two)).messages.length, 2);
    const review = await reviewVisits(phone.guest);
    assert.deepEqual(
      review.visits.map((v) => v.code),
      [checkDigits(next)],
    );
    await ask(phone.guest, 'revoke', { id: review.visits[0].id });
    await until(() => writable.closed, 'phone revoke');
    assert.equal((await reviewVisits(phone.guest)).visits.length, 0);
    assert.equal(chat.access.list().length, 0);
    console.log('PASS enrollment, delegated subset, one send and reply, mobile revocation');

    phone.guest.close();
    await until(() => !chat.web.list()[0].online, 'phone detach');
    await until(() => chat.web.list()[0].online, 'phone re-listen');
    const returning = connect(deviceKey.key, 'phone');
    await until(() => returning.ready, 'returning phone');
    await ask(returning.guest, 'forget');
    await until(() => returning.closed, 'unlink');
    assert.deepEqual(chat.web.list(), []);
    assert.equal(sends, 1);
    console.log('PASS reconnect, unlink, no duplicate sends');
  } finally {
    guests.forEach((guest) => guest.close());
    chat?.disconnected();
    await rm(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const worker = await localWorker();
  try {
    await exercise(worker.origin);
  } finally {
    await worker.stop();
  }
}
