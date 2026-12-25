import { closeSync, mkdtempSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { filmSize, pictureSize, type Dimensions } from './dimensions';

const u16 = (value: number) => Buffer.from([value >> 8, value & 255]);
const u32 = (value: number) => Buffer.concat([u16(value >>> 16), u16(value & 0xffff)]);
const padded = (length: number, ...parts: [number, Buffer | string][]): Buffer => {
  const made = Buffer.alloc(length);
  for (const [at, part] of parts) Buffer.from(part as string, 'latin1').copy(made, at);
  return made;
};
const box = (name: string, ...parts: Buffer[]): Buffer => {
  const inside = Buffer.concat(parts);
  return Buffer.concat([u32(inside.length + 8), Buffer.from(name, 'latin1'), inside]);
};

const FRAME = Buffer.concat([Buffer.from([0xff, 0xc0]), u16(8), Buffer.from([8]), u16(300), u16(400), Buffer.from([0])]);
const held = (orientation: number) => {
  const tiff = Buffer.concat([Buffer.from('MM\0*', 'latin1'), u32(8), u16(1), u16(0x112), u16(3), u32(1), u16(orientation), u16(0), u32(0)]);
  const exif = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1]), u16(exif.length + 2), exif, FRAME]);
};

it('reads how large a picture is, as it is shown', () => {
  const cases: [string, Buffer, Dimensions][] = [
    ['png', padded(24, [0, Buffer.from([0x89, 0x50, 0x4e, 0x47])], [16, u32(640)], [20, u32(480)]), { w: 640, h: 480 }],
    ['gif', padded(10, [0, 'GIF89a'], [6, Buffer.from([10, 1, 20, 0])]), { w: 266, h: 20 }],
    ['webp, extended', padded(30, [0, 'RIFF'], [8, 'WEBPVP8X'], [24, Buffer.from([99, 0, 0, 49, 0, 0])]), { w: 100, h: 50 }],
    ['webp, lossy', padded(30, [0, 'RIFF'], [8, 'WEBPVP8 '], [26, Buffer.from([100, 0x40, 50, 0])]), { w: 100, h: 50 }],
    ['webp, lossless', padded(25, [0, 'RIFF'], [8, 'WEBPVP8L'], [21, Buffer.from([99, 0x40, 0x0c, 0])]), { w: 100, h: 50 }],
    ['jpeg', Buffer.concat([Buffer.from([0xff, 0xd8]), FRAME]), { w: 400, h: 300 }],
    ['jpeg, held upright', held(1), { w: 400, h: 300 }],
    ['jpeg, held on its side', held(6), { w: 300, h: 400 }],
  ];
  for (const [name, head, size] of cases) expect(pictureSize(head), name).toEqual(size);
  const odd = [Buffer.alloc(0), Buffer.from('words'), Buffer.from([0xff, 0xd8, 0xff]), padded(24, [0, Buffer.from([0x89, 0x50, 0x4e, 0x47])])];
  for (const head of [...odd, ...cases.map(([, head]) => head.subarray(0, 9))]) expect(pictureSize(head)).toEqual({});
  console.log(`${cases.length} pictures read, ${odd.length + cases.length} broken ones without a size`);
});

it('reads how large and how long a film is, wherever its index stands', () => {
  const folder = mkdtempSync(join(tmpdir(), 'clawket-film-'));
  const sizeOf = (data: Buffer): Dimensions => {
    const path = join(folder, 'film');
    writeFileSync(path, data);
    const file = openSync(path, 'r');
    try {
      return filmSize(file, data.length);
    } finally {
      closeSync(file);
    }
  };
  const about = box('mvhd', u32(0), u32(0), u32(0), u32(1000), u32(12_400));
  const track = (w: number, h: number, isTurned: boolean) => {
    const matrix = isTurned ? [0, 0x10000, 0, -0x10000, 0] : [0x10000, 0, 0, 0, 0x10000];
    return box('trak', box('tkhd', padded(84, ...matrix.map((value, index): [number, Buffer] => [40 + index * 4, u32(value)]), [76, u32(w * 65536)], [80, u32(h * 65536)])));
  };
  const media = box('mdat', Buffer.alloc(500, 7));
  const sound = track(0, 0, false);
  expect(sizeOf(Buffer.concat([box('ftyp', Buffer.alloc(8)), box('moov', about, sound, track(1920, 1080, false)), media]))).toEqual({ w: 1920, h: 1080, secs: 12 });
  expect(sizeOf(Buffer.concat([box('ftyp', Buffer.alloc(8)), media, box('moov', about, track(1920, 1080, true), sound)]))).toEqual({ w: 1080, h: 1920, secs: 12 });
  expect(sizeOf(Buffer.concat([media, box('moov', about, sound)]))).toEqual({ secs: 12 });
  for (const odd of [Buffer.alloc(0), Buffer.alloc(200), media, Buffer.alloc(200, 255)]) expect(sizeOf(odd)).toEqual({});
  rmSync(folder, { recursive: true, force: true });
});
