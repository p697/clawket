import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { system, type System } from './system';

/** A larger picture is not worth sending whole in place of a small one. */
const ITSELF = 2 * 1024 * 1024;
const SLOW = { timeout: 15_000 };

/** `itself`: the file is small enough to serve as its own preview. */
export type Preview = { jpeg: Buffer } | 'itself';

/** A small version of a picture, or the cover of a video. The caller has checked that the file may be shown. */
export async function preview(path: string, kind: 'image' | 'video', sys: System = system): Promise<Preview | undefined> {
  if (sys.platform !== 'darwin') {
    if (kind === 'video') return undefined;
    try {
      return statSync(path).size <= ITSELF ? 'itself' : undefined;
    } catch {
      return undefined;
    }
  }
  let folder: string | undefined;
  try {
    folder = mkdtempSync(join(tmpdir(), 'clawket-preview-'));
    let from: string | undefined = path;
    if (kind === 'video') {
      await sys.run('/usr/bin/qlmanage', ['-t', '-s', '1200', '-o', folder, path], SLOW);
      const [drawn] = readdirSync(folder);
      if (!drawn) return undefined;
      from = join(folder, drawn);
    }
    const jpeg = join(folder, 'small.jpg');
    await sys.run('/usr/bin/sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '78', '-Z', '1400', from, '--out', jpeg], SLOW);
    // Both programs can fail and still end with 0, so the picture is the proof.
    return { jpeg: readFileSync(jpeg) };
  } catch {
    return undefined;
  } finally {
    if (folder) rmSync(folder, { recursive: true, force: true });
  }
}
