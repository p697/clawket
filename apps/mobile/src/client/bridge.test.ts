import type { HostState } from '@clawket/inbox';
import { canOpenFromClient } from '../web/navigation-policy';
import { fromPage, inject, PhoneBridge } from './bridge';
import { pageAvailable, Recovery } from './recovery';

const root = 'file:///android_asset/client/';
const uri = root + 'index.html';
const hello = JSON.stringify({ t: 'hello', ui: '4.0.0', run: '', v: 1 });

test('only accepts an opaque Android sender while the page is known to be loaded', () => {
  expect(fromPage(uri, null, 'null', true)).toBe(false);
  expect(fromPage(uri, uri, 'null', true)).toBe(true);
  expect(fromPage(uri, uri, 'null', false)).toBe(false);
  expect(fromPage(uri, uri, uri, false)).toBe(true);
  expect(fromPage(uri, uri, 'https://example.org', true)).toBe(false);
  expect(fromPage(uri, uri + '#b', uri, true)).toBe(false);
});

test('handshake, repeated hello and process death never hand a late answer to a new page', () => {
  const write = jest.fn();
  const receive = jest.fn();
  const bridge = new PhoneBridge(uri, true, 'run', write);
  const up = (message: string) => bridge.receive(uri, message, () => ({ device: 'phone' } as HostState), receive);
  const request = JSON.stringify({ v: 1, t: 'classic', run: 'run' });
  up(hello);
  bridge.load(uri);
  bridge.receive(uri, hello, () => undefined, receive);
  up(request);
  expect(write).not.toHaveBeenCalled();
  expect(receive).not.toHaveBeenCalled();
  up(hello);
  up(hello);
  expect(write).toHaveBeenCalledTimes(2);
  up(request.replaceAll('run', 'stale'));
  up('broken');
  up(JSON.stringify({ t: 'future', ask: '0', v: 1, run: 'run' }));
  expect(write).toHaveBeenLastCalledWith(expect.stringContaining('unsupported'));
  up(request);
  expect(receive).toHaveBeenCalledTimes(1);
  bridge.send({ t: 'answer', ask: '2', ok: true, r: 'x'.repeat(128 * 80 * 1024) });
  expect(write).toHaveBeenLastCalledWith(expect.stringContaining('failed'));
  expect(bridge.load('https://example.org')).toBe(false);
  expect(bridge.load(uri)).toBe(false);
  up(request);
  bridge.send({ t: 'back' });
  expect(receive).toHaveBeenCalledTimes(1);
  expect(write).toHaveBeenCalledTimes(4);
});

test('hands a pending outbox to the page before its matching boot and renews the id on retry', () => {
  const messages: Record<string, unknown>[] = [];
  const window = { __clawket: (json: string) => messages.push(JSON.parse(json)) };
  const bridge = new PhoneBridge(uri, true, 'run', js => Function('window', js)(window));
  const pending = [{ nonce: 'mine', at: 1, text: '中'.repeat(140_000), pics: [], state: 'unsure' as const }];
  const boot = () => ({ ...({ kind: 'phone' } as HostState), pending });
  bridge.load(uri);
  for (let i = 0; i < 2; i++) bridge.receive(uri, hello, boot, jest.fn());
  expect(messages.map(m => m.t)).toEqual(['boot/outbox', 'boot', 'boot/outbox', 'boot']);
  expect(messages[0].outbox).toEqual(pending);
  expect(messages[1].outboxId).toBe(messages[0].id);
  expect(messages[3].outboxId).toBe(messages[2].id);
  expect(messages[0].id).not.toBe(messages[2].id);
  expect(messages[1]).not.toHaveProperty('pending');
});

test('hostile strings stay JSON, including in fragments and at a surrogate pair boundary', () => {
  const hostile = '");window.broken=true;//\u2028\u2029</script>';
  const small = JSON.stringify({ text: hostile });
  const large = 'a'.repeat(80 * 1024 - 1) + '🐈' + hostile.repeat(30_000);
  const pieces: string[] = [];
  const window = {
    __clawket: jest.fn(),
    __clawketPart: jest.fn((_: string, i: number, _n: number, part: string) => { pieces[i] = part; }),
    broken: false,
  };
  const write = (script: string) => {
    expect(script).not.toMatch(/[\u2028\u2029]/);
    Function('window', script)(window);
  };
  inject(write, small, 'id');
  inject(write, large, hostile);
  expect(window.__clawket).toHaveBeenCalledWith(small);
  expect(pieces.join('')).toBe(large);
  expect(window.__clawketPart).toHaveBeenLastCalledWith(hostile, pieces.length - 1, pieces.length, pieces.at(-1));
  expect(window.broken).toBe(false);
});

test('only supports the system browser and mail', () => {
  for (const url of ['https://example.com', 'http://localhost/', 'mailto:me@example.org']) expect(canOpenFromClient(url)).toBe(true);
  for (const url of ['tel:911', 'javascript:void(0)', 'blob:data', 'data:text', 'file:///a', ' https://x', 'https:/']) {
    expect(canOpenFromClient(url)).toBe(false);
  }
});

test('only launches supported native bundles and Android WebView versions', () => {
  const page = { root, uri, provider: '111.0.0' };
  expect(pageAvailable(page, 'android', 26)).toBe(true);
  expect(pageAvailable({ ...page, provider: '110.0.0' }, 'android', 36)).toBe(false);
  expect(pageAvailable({ ...page, provider: undefined }, 'android', 36)).toBe(false);
  expect(pageAvailable(page, 'android', 25)).toBe(false);
  expect(pageAvailable({ ...page, uri: 'https://example.org' }, 'ios', 18)).toBe(false);
  expect(pageAvailable(null, 'ios', 18)).toBe(false);
  expect(pageAvailable(page, 'ios', 16.4)).toBe(true);
});

test('allows one recovery from silence or a crash loop and forgets old deaths', () => {
  const quiet = new Recovery();
  expect(quiet.retry(8_000, 'silent')).toBe(true);
  expect(quiet.retry(16_000, 'silent')).toBe(false);
  const loop = new Recovery();
  for (const at of [1, 59_000, 61_000, 71_000]) expect(loop.retry(at, 'died')).toBe(true);
  expect(loop.retry(72_000, 'died')).toBe(false);
  expect(loop.retry(150_000, 'died')).toBe(true);
});
