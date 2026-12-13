import { afterEach, describe, expect, it, vi } from 'vitest';
import { connectLink, newKey, type Lane } from '../../mobile/src/web-access/channel';
import { deviceOrigin, webOrigin } from '../../mobile/src/web-access/origins';
import { acceptsSocket, entryFor } from '../web/entry';

const preview = 'https://separate.example.com';
const events = { ready: vi.fn(), message: vi.fn(), closed: vi.fn() };
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Clawket browser and native device endpoints', () => {
  it('restricts production to the two fixed origins and explicitly opts in an isolated preview', () => {
    expect(entryFor(new URL(webOrigin), '')).toBe('browser');
    expect(entryFor(new URL(deviceOrigin), '')).toBe('device');
    for (const other of [webOrigin + '.example.com', deviceOrigin + ':444', preview, 'https://localhost']) {
      expect(entryFor(new URL(other), '')).toBeUndefined();
    }
    expect(entryFor(new URL(webOrigin.replace('https:', 'http:')), '')).toBeUndefined();
    expect(entryFor(new URL(preview), preview)).toBe('combined');
    expect(entryFor(new URL('http://127.0.0.1:3000'), '')).toBe('combined');
  });

  it('allows the waiting browser only on the page origin with an exact origin header', () => {
    expect(acceptsSocket('browser', true, webOrigin, webOrigin)).toBe(true);
    for (const other of [undefined, '', 'null', deviceOrigin, webOrigin + '.example.com']) {
      expect(acceptsSocket('browser', true, other ?? null, webOrigin)).toBe(false);
    }
    expect(acceptsSocket('device', true, deviceOrigin, deviceOrigin)).toBe(false);
    expect(acceptsSocket('browser', false, webOrigin, webOrigin)).toBe(false);
  });

  it('accepts a device with its own or an absent origin, never a different or opaque one', () => {
    expect(acceptsSocket('device', false, null, deviceOrigin)).toBe(true);
    expect(acceptsSocket('device', false, deviceOrigin, deviceOrigin)).toBe(true);
    expect(acceptsSocket('device', false, webOrigin, deviceOrigin)).toBe(false);
    expect(acceptsSocket('device', false, 'null', deviceOrigin)).toBe(false);
    expect(acceptsSocket('combined', false, null, preview)).toBe(true);
    expect(acceptsSocket('combined', true, null, preview)).toBe(false);
  });

  const roles: [Lane, 'desk' | 'guest', string][] = [
    ['visit', 'guest', webOrigin],
    ['visit', 'desk', deviceOrigin],
    ['enroll', 'desk', deviceOrigin],
    ['enroll', 'guest', deviceOrigin],
    ['phone', 'desk', deviceOrigin],
    ['phone', 'guest', deviceOrigin],
  ];
  it.each(roles)(
    'sends the %s %s to the appropriate entry without a retry or key disclosure',
    (lane, side, origin) => {
      const addresses: string[] = [];
      vi.stubGlobal(
        'WebSocket',
        class {
          constructor(url: string) {
            addresses.push(url);
          }
          close() {}
        },
      );
      const key = newKey();
      const link = connectLink(key, lane, side, events);
      link.close();
      expect(addresses).toHaveLength(1);
      const url = new URL(addresses[0]);
      expect(url.origin).toBe(origin.replace('https:', 'wss:'));
      expect(url.pathname).toMatch(new RegExp('^/wire/1/' + lane + '/' + side + '/[a-f0-9]{64}$'));
      expect(url.href).not.toContain(key);
      expect(url.search + url.hash).toBe('');
    },
  );
});
