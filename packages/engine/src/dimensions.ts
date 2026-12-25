import { readSync } from 'node:fs';

/** Of a picture or a film, so that its place is kept until it is there. */
export interface Dimensions {
  w?: number;
  h?: number;
  secs?: number;
}

/** Enough of a picture to find its size in, behind the thumbnail some cameras put first. */
export const PICTURE_HEAD = 256 * 1024;
const MOST_BOXES = 64;
/** The index of a film of some hours. */
const MOST_INDEX = 8 * 1024 * 1024;

/** What the bytes say. A file is whatever somebody made it, so anything odd in it means only that nothing is known. */
function known(read: () => Dimensions): Dimensions {
  try {
    const { w = 0, h = 0, secs = 0 } = read();
    return { ...(w > 0 && h > 0 ? { w, h } : {}), ...(secs > 0 ? { secs } : {}) };
  } catch {
    return {};
  }
}

export const pictureSize = (head: Buffer): Dimensions => known(() => picture(head));
export const filmSize = (file: number, size: number): Dimensions => known(() => film(file, size));

function picture(head: Buffer): Dimensions {
  if (head.readUInt32BE(0) === 0x89504e47) return { w: head.readUInt32BE(16), h: head.readUInt32BE(20) };
  if (head.toString('latin1', 0, 3) === 'GIF') return { w: head.readUInt16LE(6), h: head.readUInt16LE(8) };
  if (head.toString('latin1', 8, 12) === 'WEBP') return webp(head);
  return head.readUInt16BE(0) === 0xffd8 ? jpeg(head) : {};
}

function webp(head: Buffer): Dimensions {
  switch (head.toString('latin1', 12, 16)) {
    case 'VP8X':
      return { w: head.readUIntLE(24, 3) + 1, h: head.readUIntLE(27, 3) + 1 };
    case 'VP8 ':
      return { w: head.readUInt16LE(26) & 0x3fff, h: head.readUInt16LE(28) & 0x3fff };
    case 'VP8L': {
      const bits = head.readUInt32LE(21);
      return { w: (bits & 0x3fff) + 1, h: ((bits >>> 14) & 0x3fff) + 1 };
    }
    default:
      return {};
  }
}

function jpeg(head: Buffer): Dimensions {
  let isTurned = false;
  for (let at = 2; head[at] === 0xff; at += 2 + head.readUInt16BE(at + 2)) {
    const marker = head[at + 1]!;
    if (marker === 0xe1 && head.toString('latin1', at + 4, at + 8) === 'Exif') isTurned = orientation(head, at + 10) > 4;
    // A frame of any kind. The three between them are tables.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      const [h, w] = [head.readUInt16BE(at + 5), head.readUInt16BE(at + 7)];
      return isTurned ? { w: h, h: w } : { w, h };
    }
  }
  return {};
}

/** How the camera was held. Above 4 it was turned, so width and height change places. */
function orientation(head: Buffer, tiff: number): number {
  const isLittle = head.toString('latin1', tiff, tiff + 2) === 'II';
  const short = (at: number) => (isLittle ? head.readUInt16LE(at) : head.readUInt16BE(at));
  const list = tiff + (isLittle ? head.readUInt32LE(tiff + 4) : head.readUInt32BE(tiff + 4));
  for (let index = 0; index < short(list); index += 1) {
    const entry = list + 2 + index * 12;
    if (short(entry) === 0x112) return short(entry + 8);
  }
  return 0;
}

/** MP4 and MOV keep size and length in an index, which may stand at the end of the file. */
function film(file: number, size: number): Dimensions {
  const head = Buffer.alloc(16);
  for (let at = 0, boxes = 0; at + 8 < size && boxes < MOST_BOXES; boxes += 1) {
    readSync(file, head, 0, 16, at);
    const short = head.readUInt32BE(0);
    const length = short === 1 ? Number(head.readBigUInt64BE(8)) : short || size - at;
    if (length < 8) return {};
    if (head.toString('latin1', 4, 8) === 'moov') {
      const index = Buffer.alloc(Math.min(length, size - at, MOST_INDEX));
      readSync(file, index, 0, index.length, at);
      return filmIndex(index);
    }
    at += length;
  }
  return {};
}

function filmIndex(index: Buffer): Dimensions {
  const about = index.indexOf('mvhd');
  const isLong = index[about + 4] === 1;
  const rate = index.readUInt32BE(about + (isLong ? 24 : 16));
  const length = isLong ? Number(index.readBigUInt64BE(about + 28)) : index.readUInt32BE(about + 20);
  const secs = rate ? Math.round(length / rate) : 0;
  // The first track with a picture. Sound has none.
  for (let track = index.indexOf('tkhd'); track > 0; track = index.indexOf('tkhd', track + 4)) {
    const matrix = track + (index[track + 4] === 1 ? 56 : 44);
    if (matrix + 44 > index.length) break;
    const [w, h] = [index.readUInt32BE(matrix + 36) >>> 16, index.readUInt32BE(matrix + 40) >>> 16];
    const isTurned = index.readInt32BE(matrix) === 0 && index.readInt32BE(matrix + 4) !== 0;
    if (w && h) return isTurned ? { w: h, h: w, secs } : { w, h, secs };
  }
  return { secs };
}
