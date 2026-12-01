import zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { dshHistory, dshSummary, parseDshLog } from './log.js';
import { decodeZstd, zstdFrames } from './zstd.js';
import { sampleEvents } from './log-fixture.test.js';

const compress = (zlib as unknown as { zstdCompressSync: (input: Buffer) => Buffer }).zstdCompressSync;
const line = (value: object) => `${JSON.stringify(value)}\n`;
const header = { type: 'session', version: 4, id: 's1', createdAt: 1, cwd: '/w', isSeeded: false, delegationDepth: 0 };



describe('DeepSeek Harness zstd frames', () => {
  it('decodes every appended frame, not only the first', async () => {
    const text = [line(header), ...sampleEvents.map(line)];
    const buffer = Buffer.concat([compress(Buffer.from(text[0])), compress(Buffer.from(text.slice(1, 4).join(''))), compress(Buffer.from(text.slice(4).join('')))]);
    expect(zstdFrames(buffer).frames).toHaveLength(3);
    const decoded = await decodeZstd(buffer);
    expect(decoded).toEqual({ text: text.join(''), truncated: false });
  });

  it('keeps complete frames when the last frame is still being written', async () => {
    const first = compress(Buffer.from(line(header)));
    const second = compress(Buffer.from(sampleEvents.map(line).join('')));
    const result = zstdFrames(Buffer.concat([first, second.subarray(0, second.length - 3)]));
    expect(result.frames).toHaveLength(1);
    expect(result.truncated).toBe(true);
  });

  it('skips skippable frames and rejects data that is not zstd', () => {
    const skippable = Buffer.alloc(12); skippable.writeUInt32LE(0x184d2a50, 0); skippable.writeUInt32LE(4, 4);
    expect(zstdFrames(Buffer.concat([skippable, compress(Buffer.from('x\n'))])).frames).toHaveLength(1);
    expect(() => zstdFrames(Buffer.from('{"type":"session"}\n'))).toThrow(/not a zstd stream/);
  });
});

describe('DeepSeek Harness log projection', () => {
  const text = [header, ...sampleEvents].map(line).join('');

  it('shows human prompts, replies and tool steps, never runtime context', () => {
    const rows = dshHistory(parseDshLog(text).events);
    expect(rows.map(row => [row.role, row.text])).toEqual([['user', '列出文件'], ['tool', ''], ['assistant', '只有 README.md']]);
    expect(rows[1].tool).toMatchObject({ name: 'bash', callId: 'c1', status: 'success', input: { command: 'ls' }, output: 'README.md', durationMs: 50 });
    expect(rows[2]).toMatchObject({ id: 'a2:text:0', model: 'deepseek-v4-pro', timestampMs: 300, usage: { input: 5, output: 7, cacheRead: 150, total: 162 } });
  });

  it('summarizes title, model, preview, open turn and per-step usage', () => {
    const summary = dshSummary(parseDshLog(text).events);
    expect(summary).toMatchObject({ title: '列出文件', model: 'deepseek-v4-pro', provider: 'deepseek-official', preview: '只有 README.md', lastActivityAt: 300, turnOpen: false });
    expect(summary.usage.map(row => row.input + row.output + row.cacheRead)).toEqual([160, 162]);
    const open = dshSummary(parseDshLog([header, ...sampleEvents.slice(0, 6)].map(line).join('')).events);
    expect(open.turnOpen).toBe(true);
  });

  it('tolerates only an unfinished last line and refuses unknown formats', () => {
    expect(parseDshLog(`${text}{"type":"assi`).truncated).toBe(true);
    expect(() => parseDshLog(`${line(header)}{broken\n${line(sampleEvents[0])}`)).toThrow(/corrupted/);
    expect(() => parseDshLog(line({ ...header, version: 9 }))).toThrow(/format Clawket does not read/);
    expect(() => parseDshLog(line(sampleEvents[0]))).toThrow(/no valid header/);
    expect(() => parseDshLog('')).toThrow(/no valid header/);
  });
});
