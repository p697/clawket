import { execFile } from 'node:child_process';
import zlib from 'node:zlib';
import { DshFault } from './errors.js';

const FRAME_MAGIC = 0xfd2fb528;
const SKIPPABLE_MASK = 0xfffffff0;
const SKIPPABLE_MAGIC = 0x184d2a50;

/**
 * DeepSeek Harness appends one zstd frame per flushed batch. Node's one-shot
 * decoder stops after the first frame, so frames are located here and decoded
 * one by one. Skippable frames are dropped; a truncated tail (a write in
 * progress) ends the list instead of failing the whole log.
 */
export function zstdFrames(buffer: Buffer): { frames: Buffer[]; truncated: boolean } {
  const frames: Buffer[] = [];
  let offset = 0;
  while (offset < buffer.length) {
    if (buffer.length - offset < 8) return { frames, truncated: true };
    const magic = buffer.readUInt32LE(offset);
    if ((magic & SKIPPABLE_MASK) === SKIPPABLE_MAGIC) {
      const size = buffer.readUInt32LE(offset + 4);
      if (offset + 8 + size > buffer.length) return { frames, truncated: true };
      offset += 8 + size;
      continue;
    }
    if (magic !== FRAME_MAGIC) throw new DshFault('DeepSeek Harness conversation log is not a zstd stream');
    const start = offset;
    const descriptor = buffer[offset + 4];
    const fcsFlag = descriptor >> 6;
    const singleSegment = (descriptor >> 5) & 1;
    const checksum = (descriptor >> 2) & 1;
    const dictionaryFlag = descriptor & 3;
    if ((descriptor >> 3) & 1) throw new DshFault('DeepSeek Harness conversation log uses an unsupported zstd frame');
    offset += 5 + (singleSegment ? 0 : 1) + [0, 1, 2, 4][dictionaryFlag] + [singleSegment ? 1 : 0, 2, 4, 8][fcsFlag];
    let last = false;
    while (!last) {
      if (offset + 3 > buffer.length) return { frames, truncated: true };
      const header = buffer[offset] | (buffer[offset + 1] << 8) | (buffer[offset + 2] << 16);
      last = (header & 1) === 1;
      const type = (header >> 1) & 3;
      const size = header >>> 3;
      if (type === 3) throw new DshFault('DeepSeek Harness conversation log has a corrupted zstd block');
      offset += 3 + (type === 1 ? 1 : size);
      if (offset > buffer.length) return { frames, truncated: true };
    }
    if (checksum) offset += 4;
    if (offset > buffer.length) return { frames, truncated: true };
    frames.push(buffer.subarray(start, offset));
  }
  return { frames, truncated: false };
}

type ZstdSync = (input: Buffer) => Buffer;
const inProcess = (zlib as unknown as { zstdDecompressSync?: ZstdSync }).zstdDecompressSync;

/** Node 22.15+/23.8+ decode in process; older Bridges use a Node that ships with DeepSeek Harness. */
export async function decodeZstd(buffer: Buffer, helperNode?: string): Promise<{ text: string; truncated: boolean }> {
  const { frames, truncated } = zstdFrames(buffer);
  if (inProcess) return { text: frames.map(frame => inProcess(frame).toString('utf8')).join(''), truncated };
  if (!helperNode) throw new DshFault('Reading DeepSeek Harness history needs Node.js 22.15 or later. Update Node.js on the computer.');
  const script = "const z=require('zlib');const c=[];process.stdin.on('data',d=>c.push(d));process.stdin.on('end',()=>{const b=Buffer.concat(c);let o=0;const out=[];for(const n of JSON.parse(process.argv[1])){out.push(z.zstdDecompressSync(b.subarray(o,o+n)));o+=n}process.stdout.write(Buffer.concat(out))})";
  const text = await new Promise<string>((resolve, reject) => {
    const child = execFile(helperNode, ['-e', script, JSON.stringify(frames.map(frame => frame.length))],
      { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, maxBuffer: 256 * 1024 * 1024, encoding: 'utf8', timeout: 30_000 },
      (error, stdout) => error ? reject(new DshFault('DeepSeek Harness history could not be decoded on this computer.')) : resolve(stdout));
    child.stdin?.end(Buffer.concat(frames));
  });
  return { text, truncated };
}
