import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** The licenses of every npm package that ended up in the script. */
export async function writeNotices(root, out, ...metafiles) {
  // Input files can belong to trees that esbuild discarded (e.g. the syntax parser behind a URL helper).
  const bundled = metafiles.flatMap(meta => Object.values(meta.outputs)).flatMap(({ inputs }) =>
    Object.entries(inputs).filter(([, info]) => info.bytesInOutput > 0).map(([file]) => file));
  const folders = new Set(bundled
    .map((file) => /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(file.split(path.sep).join('/'))?.[1])
    .filter(Boolean));
  if (!folders.size) throw new Error('The build bundled no npm package, expected third-party modules');
  const notices = await Promise.all([...folders].sort().map(async (folder) => {
    const where = path.resolve(root, folder);
    const { name, version } = JSON.parse(await readFile(path.join(where, 'package.json'), 'utf8'));
    const file = (await readdir(where)).find((entry) => /^licen[cs]e/i.test(entry));
    if (!file) throw new Error(`${name} has no license file`);
    return `${name} ${version}\n\n${(await readFile(path.join(where, file), 'utf8')).trim()}\n`;
  }));
  await writeFile(path.join(out, 'licenses.txt'), notices.join(`\n${'-'.repeat(72)}\n\n`));
}
