import { readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { fakeSystem } from '../../test/fake-system';
import { temporaryHome } from '../../test/home';
import { system } from './system';
import { preview } from './thumbs';

const QLMANAGE = '/usr/bin/qlmanage';
const SIPS = '/usr/bin/sips';
const left = () => readdirSync(tmpdir()).filter((name) => name.startsWith('clawket-preview-')).length;
const after = (args: readonly string[], option: string) => args[args.indexOf(option) + 1]!;

/** A grey picture, large enough to be worth making smaller. */
function png(size: number): Buffer {
  const crc = (data: Buffer) => {
    let sum = ~0;
    for (const byte of data) {
      sum ^= byte;
      for (let bit = 0; bit < 8; bit += 1) sum = sum & 1 ? (sum >>> 1) ^ 0xedb88320 : sum >>> 1;
    }
    return ~sum >>> 0;
  };
  const number = (value: number) => {
    const bytes = Buffer.alloc(4);
    bytes.writeUInt32BE(value);
    return bytes;
  };
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    return Buffer.concat([number(data.length), body, number(crc(body))]);
  };
  const header = Buffer.concat([number(size), number(size), Buffer.from([8, 0, 0, 0, 0])]);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.alloc(size * (size + 1), 128))), chunk('IEND', Buffer.alloc(0))]);
}

describe('small versions of files', () => {
  it.skipIf(process.platform === 'win32')('are drawn by macOS, a video by way of its cover, and leave nothing behind', async () => {
    const before = left();
    const mac = fakeSystem('darwin', { programs: {
      [QLMANAGE]: (args) => { writeFileSync(join(after(args, '-o'), 'clip.mp4.png'), 'cover'); return ''; },
      [SIPS]: (args) => { writeFileSync(after(args, '--out'), `small ${args.at(-3)!.split('/').at(-1)}`); return ''; },
    } });
    expect(await preview('/a/photo.heic', 'image', mac)).toEqual({ jpeg: Buffer.from('small photo.heic') });
    expect(await preview('/a/clip.mp4', 'video', mac)).toEqual({ jpeg: Buffer.from('small clip.mp4.png') });
    expect(mac.calls.map(({ program }) => program)).toEqual([SIPS, QLMANAGE, SIPS]);
    expect(left()).toBe(before);
  });

  it('are missing when a program is missing, or ends well without a picture', async () => {
    const before = left();
    for (const programs of [undefined, { [QLMANAGE]: '', [SIPS]: '' }]) {
      for (const kind of ['image', 'video'] as const) expect(await preview('/a/b', kind, fakeSystem('darwin', { programs }))).toBeUndefined();
    }
    expect(left()).toBe(before);
  });

  it('are the picture itself elsewhere, up to 2 MB', async () => {
    const home = temporaryHome();
    const file = (name: string, size: number) => {
      writeFileSync(join(home, name), Buffer.alloc(size));
      return join(home, name);
    };
    for (const platform of ['linux', 'win32'] as const) {
      const sys = fakeSystem(platform);
      expect(await preview(file('small.png', 2 * 1024 * 1024), 'image', sys)).toBe('itself');
      expect(await preview(file('large.png', 2 * 1024 * 1024 + 1), 'image', sys)).toBeUndefined();
      expect(await preview(join(home, 'gone.png'), 'image', sys)).toBeUndefined();
      expect(await preview(file('clip.mp4', 9), 'video', sys)).toBeUndefined();
      expect(sys.calls).toEqual([]);
    }
  });

  it.runIf(process.platform === 'darwin')('are drawn by this Mac', async () => {
    const path = join(temporaryHome(), 'photo.png');
    writeFileSync(path, png(2000));
    const drawn = await preview(path, 'image', system);
    expect(drawn).toHaveProperty('jpeg');
    expect((drawn as { jpeg: Buffer }).jpeg.subarray(0, 3).toString('hex')).toBe('ffd8ff');
  }, 40_000);
});
